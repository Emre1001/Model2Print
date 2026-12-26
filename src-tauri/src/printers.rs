//! Printer control over the local network: Moonraker (Klipper) and Bambu Lab LAN mode.
use rumqttc::{Client, Event, MqttOptions, Packet, QoS, TlsConfiguration, Transport};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Printer {
    pub id: String,
    pub name: String,
    /// "moonraker" or "bambu"
    pub kind: String,
    pub host: String,
    #[serde(default)]
    pub serial: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub model: String,
}

pub fn check_host(h: &str) -> Result<(), String> {
    if h.is_empty() || !h.chars().all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c)) {
        return Err("enter an IP address or host name (without http://)".into());
    }
    Ok(())
}

/// Bambu printers use a self-signed certificate, so it cannot be checked against public roots.
#[derive(Debug)]
struct LanCert(Arc<rustls::crypto::CryptoProvider>);

impl ServerCertVerifier for LanCert {
    fn verify_server_cert(&self, _: &CertificateDer, _: &[CertificateDer], _: &ServerName, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

fn tls() -> Arc<rustls::ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    Arc::new(
        rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .expect("tls versions")
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(LanCert(provider)))
            .with_no_client_auth(),
    )
}

struct Bambu {
    config: Printer,
    client: Client,
    state: Arc<Mutex<Value>>,
    error: Arc<Mutex<String>>,
    stop: Arc<AtomicBool>,
}

impl Drop for Bambu {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.client.try_disconnect();
    }
}

impl Bambu {
    fn connect(p: &Printer) -> Bambu {
        let mut o = MqttOptions::new(format!("m2p-{}", p.id), p.host.clone(), 8883);
        o.set_credentials("bblp", p.code.clone());
        o.set_transport(Transport::Tls(TlsConfiguration::Rustls(tls())));
        o.set_keep_alive(Duration::from_secs(30));
        o.set_max_packet_size(512 * 1024, 64 * 1024);
        let (client, mut connection) = Client::new(o, 32);
        let state = Arc::new(Mutex::new(json!({})));
        let error = Arc::new(Mutex::new(String::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let (c, st, er, sp, serial) = (client.clone(), state.clone(), error.clone(), stop.clone(), p.serial.clone());
        std::thread::spawn(move || {
            for event in connection.iter() {
                if sp.load(Ordering::Relaxed) {
                    break;
                }
                match event {
                    Ok(Event::Incoming(Packet::ConnAck(_))) => {
                        er.lock().unwrap().clear();
                        let _ = c.try_subscribe(format!("device/{serial}/report"), QoS::AtMostOnce);
                        let _ = c.try_publish(format!("device/{serial}/request"), QoS::AtMostOnce, false, json!({"pushing":{"sequence_id":"0","command":"pushall"}}).to_string());
                    }
                    Ok(Event::Incoming(Packet::Publish(m))) => {
                        if let Ok(v) = serde_json::from_slice::<Value>(&m.payload) {
                            if let Some(print) = v["print"].as_object() {
                                let mut s = st.lock().unwrap();
                                for (k, val) in print {
                                    s[k] = val.clone();
                                }
                            }
                        }
                    }
                    Err(e) => {
                        *er.lock().unwrap() = e.to_string();
                        std::thread::sleep(Duration::from_secs(5));
                    }
                    _ => {}
                }
            }
        });
        Bambu { config: p.clone(), client, state, error, stop }
    }

    fn send(&self, body: Value) -> Result<(), String> {
        let e = self.error.lock().unwrap().clone();
        if !e.is_empty() {
            return Err(e);
        }
        self.client.try_publish(format!("device/{}/request", self.config.serial), QoS::AtMostOnce, false, body.to_string()).map_err(|e| e.to_string())
    }
}

#[derive(Default)]
pub struct Links(Mutex<HashMap<String, Bambu>>);

impl Links {
    fn with<T>(&self, p: &Printer, f: impl FnOnce(&Bambu) -> T) -> T {
        let mut map = self.0.lock().unwrap();
        if map.get(&p.id).map(|b| b.config != *p).unwrap_or(true) {
            map.insert(p.id.clone(), Bambu::connect(p));
        }
        f(&map[&p.id])
    }

    pub fn forget(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(4)).timeout(Duration::from_secs(20)).build()
}

fn moon_url(p: &Printer, path: &str) -> String {
    let host = if p.host.contains(':') { p.host.clone() } else { format!("{}:7125", p.host) };
    format!("http://{host}{path}")
}

fn moon_get(p: &Printer, path: &str) -> Result<Value, String> {
    agent().get(&moon_url(p, path)).call().map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())
}

fn moon_post(p: &Printer, path: &str) -> Result<(), String> {
    agent().post(&moon_url(p, path)).call().map(|_| ()).map_err(|e| e.to_string())
}

/// Common status shape for both protocols.
pub fn status(p: &Printer, links: &Links) -> Result<Value, String> {
    if p.kind == "bambu" {
        return links.with(p, |b| {
            let s = b.state.lock().unwrap().clone();
            let error = b.error.lock().unwrap().clone();
            if s.as_object().map(|o| o.is_empty()).unwrap_or(true) {
                return if error.is_empty() { Ok(json!({ "state": "connecting" })) } else { Err(error) };
            }
            Ok(json!({
                "state": s["gcode_state"], "file": s["subtask_name"], "progress": s["mc_percent"],
                "remaining": s["mc_remaining_time"], "nozzle": s["nozzle_temper"], "bed": s["bed_temper"],
                "layer": s["layer_num"], "layers": s["total_layer_num"], "speed": s["spd_lvl"], "ams": s["ams"]["ams"],
            }))
        });
    }
    let v = moon_get(p, "/printer/objects/query?print_stats&extruder&heater_bed&virtual_sdcard&gcode_move")?;
    let s = &v["result"]["status"];
    Ok(json!({
        "state": s["print_stats"]["state"], "file": s["print_stats"]["filename"],
        "progress": s["virtual_sdcard"]["progress"].as_f64().map(|x| (x * 100.0).round()),
        "nozzle": s["extruder"]["temperature"], "bed": s["heater_bed"]["temperature"],
        "speed": s["gcode_move"]["speed_factor"],
    }))
}

pub fn action(p: &Printer, links: &Links, what: &str) -> Result<(), String> {
    if p.kind == "bambu" {
        let speed = |level: &str| json!({"print":{"sequence_id":"0","command":"print_speed","param":level}});
        let simple = |c: &str| json!({"print":{"sequence_id":"0","command":c,"param":""}});
        let light = |m: &str| json!({"system":{"sequence_id":"0","command":"ledctrl","led_node":"chamber_light","led_mode":m,"led_on_time":500,"led_off_time":500,"loop_times":0,"interval_time":0}});
        let body = match what {
            "pause" => simple("pause"),
            "resume" => simple("resume"),
            "stop" => simple("stop"),
            "quiet" => speed("1"),
            "normal" => speed("2"),
            "sport" => speed("3"),
            "ludicrous" => speed("4"),
            "light_on" => light("on"),
            "light_off" => light("off"),
            _ => return Err("this printer does not support that action".into()),
        };
        return links.with(p, |b| b.send(body));
    }
    let script = |g: &str| moon_post(p, &format!("/printer/gcode/script?script={}", g.replace(' ', "%20")));
    match what {
        "pause" | "resume" => moon_post(p, &format!("/printer/print/{what}")),
        "stop" => moon_post(p, "/printer/print/cancel"),
        "emergency" => moon_post(p, "/printer/emergency_stop"),
        "quiet" => script("M220 S50"),
        "normal" => script("M220 S100"),
        "sport" => script("M220 S125"),
        "ludicrous" => script("M220 S150"),
        "home" => script("G28"),
        "cooldown" => script("TURN_OFF_HEATERS"),
        _ => Err("this printer does not support that action".into()),
    }
}

pub fn upload(p: &Printer, name: &str, gcode: &str, start: bool) -> Result<(), String> {
    if p.kind != "moonraker" {
        return Err("direct upload works with Klipper/Moonraker printers. For Bambu use USB or Bambu Studio.".into());
    }
    let boundary = "----model2print7f3a";
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"print\"\r\n\r\n{start}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: text/x.gcode\r\n\r\n{gcode}\r\n--{boundary}--\r\n"
    );
    agent()
        .post(&moon_url(p, "/server/files/upload"))
        .set("Content-Type", &format!("multipart/form-data; boundary={boundary}"))
        .send_string(&body)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Returns an image URL (Moonraker) or one JPEG as data URL (Bambu A1 and P1).
pub fn camera(p: &Printer) -> Result<String, String> {
    if p.kind == "moonraker" {
        let v = moon_get(p, "/server/webcams/list")?;
        let url = v["result"]["webcams"][0]["snapshot_url"].as_str().filter(|u| !u.is_empty()).ok_or("no webcam configured")?;
        let host = p.host.split(':').next().unwrap_or(&p.host);
        return Ok(if url.starts_with("http") { url.into() } else { format!("http://{host}{url}") });
    }
    let fail = |e: std::io::Error| format!("camera: {e} (A1/P1 only, X1 uses RTSP)");
    let addr = (p.host.as_str(), 6000).to_socket_addrs().map_err(fail)?.next().ok_or("unknown host")?;
    let sock = TcpStream::connect_timeout(&addr, Duration::from_secs(4)).map_err(fail)?;
    sock.set_read_timeout(Some(Duration::from_secs(6))).map_err(fail)?;
    let name = ServerName::try_from(p.host.clone()).map_err(|e| e.to_string())?;
    let conn = rustls::ClientConnection::new(tls(), name).map_err(|e| e.to_string())?;
    let mut stream = rustls::StreamOwned::new(conn, sock);
    let mut auth = [0u8; 80];
    auth[0..4].copy_from_slice(&0x40u32.to_le_bytes());
    auth[4..8].copy_from_slice(&0x3000u32.to_le_bytes());
    auth[16..20].copy_from_slice(b"bblp");
    let code = p.code.as_bytes();
    auth[48..48 + code.len().min(32)].copy_from_slice(&code[..code.len().min(32)]);
    stream.write_all(&auth).map_err(fail)?;
    let mut head = [0u8; 16];
    stream.read_exact(&mut head).map_err(fail)?;
    let len = u32::from_le_bytes(head[0..4].try_into().unwrap()) as usize;
    if len == 0 || len > 8 * 1024 * 1024 {
        return Err("camera sent an unexpected frame".into());
    }
    let mut jpeg = vec![0; len];
    stream.read_exact(&mut jpeg).map_err(fail)?;
    use base64::Engine;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg)))
}
