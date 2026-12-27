use chrono::Local;
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::net::Ipv4Addr;
use std::thread;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::NetworkManagement::IpHelper::{
    IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY, IP_SUCCESS,
};

const PROBE_PING_COUNT: usize = 12;
const PROBE_SPACING_MS: u64 = 90;
const PROBE_TIMEOUT_MS: u32 = 1000;
const PROBE_PAYLOAD: &[u8] = b"ApexCoreNetProbe";

struct IcmpHandle(HANDLE);

impl Drop for IcmpHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = IcmpCloseHandle(self.0);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetProbeReport {
    pub target_ip: String,
    pub sent: usize,
    pub received: usize,
    pub loss_pct: f64,
    pub min_ms: f64,
    pub avg_ms: f64,
    pub p95_ms: f64,
    pub max_ms: f64,
    pub jitter_ms: f64,
    pub samples_ms: Vec<Option<f64>>,
    pub timestamp: String,
}

#[inline]
pub fn ipv4_to_ipaddr(ip: Ipv4Addr) -> u32 {
    u32::from_ne_bytes(ip.octets())
}

pub fn compute_probe_stats(target_ip: &str, samples: &[Option<f64>]) -> NetProbeReport {
    let sent = samples.len();
    let ok: Vec<f64> = samples.iter().filter_map(|&v| v).collect();
    let received = ok.len();
    let loss_pct = if sent > 0 {
        (((sent - received) as f64) / (sent as f64)) * 100.0
    } else {
        0.0
    };

    let (min_ms, avg_ms, p95_ms, max_ms) = if ok.is_empty() {
        (0.0, 0.0, 0.0, 0.0)
    } else {
        let mut sorted = ok.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let sum: f64 = sorted.iter().sum();
        let p95_idx = ((sorted.len() as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(sorted.len() - 1);
        (
            sorted[0],
            sum / (sorted.len() as f64),
            sorted[p95_idx],
            sorted[sorted.len() - 1],
        )
    };

    // Mean absolute delta between consecutive successful RTT samples (RFC 3550-style jitter).
    let mut jitter_sum = 0.0;
    let mut jitter_pairs = 0usize;
    let mut prev_ok: Option<f64> = None;
    for sample in samples {
        if let Some(rtt) = *sample {
            if let Some(prev) = prev_ok {
                jitter_sum += (rtt - prev).abs();
                jitter_pairs += 1;
            }
            prev_ok = Some(rtt);
        }
    }
    let jitter_ms = if jitter_pairs > 0 {
        jitter_sum / (jitter_pairs as f64)
    } else {
        0.0
    };

    NetProbeReport {
        target_ip: target_ip.to_string(),
        sent,
        received,
        loss_pct,
        min_ms,
        avg_ms,
        p95_ms,
        max_ms,
        jitter_ms,
        samples_ms: samples.to_vec(),
        timestamp: Local::now().format("%H:%M:%S").to_string(),
    }
}

pub fn validate_probe_ipv4(target: &str) -> Result<Ipv4Addr, String> {
    let trimmed = target.trim();
    let ip: Ipv4Addr = trimmed
        .parse()
        .map_err(|_| format!("Invalid IPv4 address: {trimmed}"))?;
    if ip.is_unspecified() || ip.is_broadcast() {
        return Err(format!("Unsupported target IPv4 address: {ip}"));
    }
    Ok(ip)
}

pub fn run_network_probe(target: &str) -> Result<NetProbeReport, String> {
    let ip = validate_probe_ipv4(target)?;
    let dest_addr = ipv4_to_ipaddr(ip);

    let handle = unsafe { IcmpCreateFile() }
        .map_err(|e| format!("IcmpCreateFile failed (iphlpapi.dll): {e}"))?;
    let icmp = IcmpHandle(handle);

    let reply_byte_len = std::mem::size_of::<ICMP_ECHO_REPLY>() + PROBE_PAYLOAD.len() + 64;
    let word_len = reply_byte_len.div_ceil(std::mem::size_of::<u64>());
    let mut reply_buf = vec![0u64; word_len];
    let reply_size = (reply_buf.len() * std::mem::size_of::<u64>()) as u32;

    let mut samples = Vec::with_capacity(PROBE_PING_COUNT);

    for i in 0..PROBE_PING_COUNT {
        let t0 = Instant::now();
        let count = unsafe {
            IcmpSendEcho(
                icmp.0,
                dest_addr,
                PROBE_PAYLOAD.as_ptr().cast::<c_void>(),
                PROBE_PAYLOAD.len() as u16,
                None,
                reply_buf.as_mut_ptr().cast::<c_void>(),
                reply_size,
                PROBE_TIMEOUT_MS,
            )
        };
        let wall_ms = t0.elapsed().as_secs_f64() * 1000.0;

        if count > 0 {
            let reply = unsafe { &*(reply_buf.as_ptr().cast::<ICMP_ECHO_REPLY>()) };
            if reply.Status == IP_SUCCESS {
                // Prefer sub-millisecond wall-clock timing for smooth jitter graphs when reasonable.
                let rtt = if wall_ms > 0.01 && (wall_ms - reply.RoundTripTime as f64).abs() < 25.0 {
                    wall_ms
                } else {
                    reply.RoundTripTime as f64
                };
                samples.push(Some(rtt));
            } else {
                samples.push(None);
            }
        } else {
            samples.push(None);
        }

        if i + 1 < PROBE_PING_COUNT {
            thread::sleep(Duration::from_millis(PROBE_SPACING_MS));
        }
    }

    Ok(compute_probe_stats(&ip.to_string(), &samples))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipv4_to_ipaddr_uses_network_byte_order() {
        let ip = Ipv4Addr::new(1, 2, 3, 4);
        assert_eq!(ipv4_to_ipaddr(ip).to_ne_bytes(), [1, 2, 3, 4]);
    }

    #[test]
    fn compute_probe_stats_calculates_loss_and_jitter() {
        let samples = vec![Some(10.0), Some(14.0), None, Some(12.0), Some(16.0)];
        let rep = compute_probe_stats("1.1.1.1", &samples);
        assert_eq!(rep.sent, 5);
        assert_eq!(rep.received, 4);
        assert!((rep.loss_pct - 20.0).abs() < 0.01);
        assert!((rep.min_ms - 10.0).abs() < 0.01);
        assert!((rep.max_ms - 16.0).abs() < 0.01);
        assert!((rep.avg_ms - 13.0).abs() < 0.01);
        // Deltas: |14-10|=4, |12-14|=2, |16-12|=4 -> avg 10/3
        assert!((rep.jitter_ms - (10.0 / 3.0)).abs() < 0.01);
    }

    #[test]
    fn validate_probe_ipv4_rejects_unspecified_and_broadcast() {
        assert!(validate_probe_ipv4("1.1.1.1").is_ok());
        assert!(validate_probe_ipv4("0.0.0.0").is_err());
        assert!(validate_probe_ipv4("255.255.255.255").is_err());
        assert!(validate_probe_ipv4("not-an-ip").is_err());
    }

    #[test]
    fn live_icmp_probe_loopback_and_public() {
        let lo = run_network_probe("127.0.0.1").expect("loopback ICMP probe should succeed");
        println!(
            "ICMP 127.0.0.1: {}/{} loss={:.1}% avg={:.2}ms p95={:.2}ms jitter={:.2}ms",
            lo.received, lo.sent, lo.loss_pct, lo.avg_ms, lo.p95_ms, lo.jitter_ms
        );
        assert!(lo.received > 0, "Expected loopback ICMP replies");

        if std::env::var_os("CI").is_none() {
            match run_network_probe("1.1.1.1") {
                Ok(pub_rep) => println!(
                    "ICMP 1.1.1.1: {}/{} loss={:.1}% min={:.2}ms avg={:.2}ms p95={:.2}ms max={:.2}ms jitter={:.2}ms",
                    pub_rep.received,
                    pub_rep.sent,
                    pub_rep.loss_pct,
                    pub_rep.min_ms,
                    pub_rep.avg_ms,
                    pub_rep.p95_ms,
                    pub_rep.max_ms,
                    pub_rep.jitter_ms
                ),
                Err(e) => println!("ICMP 1.1.1.1 warning: {e}"),
            }
        }
    }
}
