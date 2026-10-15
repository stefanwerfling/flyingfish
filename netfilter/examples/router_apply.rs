//! M5b verification: build a representative router config with `build_router_batch`, apply it
//! via our socket, and dump the result. Run in a rootless netns:
//!
//!   cargo build --example router_apply
//!   unshare -rn bash -c './target/debug/examples/router_apply && nft list ruleset'
//!
//! Config: WAN eth0; LAN eth1 (nat44 + nat66); routing on; one IPv4 host-forward
//! tcp/8096 → 192.168.50.10; one router pinhole tcp/22222.

use flyingfish_netfilter::router::{build_router_batch, LanNat, PortForward};
use flyingfish_netfilter::socket;

fn pf(proto: &str, family: &str, wan: u16, ttype: &str, host: &str, hport: u16) -> PortForward {
    PortForward {
        proto: proto.into(),
        family: family.into(),
        wan_port: wan,
        wan_port_end: 0,
        target_type: ttype.into(),
        host: host.into(),
        host_port: hport,
        in_interface: String::new(),
    }
}

fn main() {
    let lans = vec![LanNat { name: "eth1".into(), nat44: true, ipv6_mode: "nat66".into() }];
    let forwards = vec![
        pf("tcp", "ipv4", 8096, "host", "192.168.50.10", 8096),
        pf("tcp", "", 22222, "router", "", 0),
    ];

    // existing[] empty here; on the box it comes from socket::list_tables().
    let bytes = build_router_batch("eth0", &lans, true, &forwards, &[]).expect("build");
    match socket::apply(&bytes) {
        Ok(()) => println!("OK: router ruleset applied"),
        Err(e) => {
            eprintln!("FAIL: {e}");
            std::process::exit(1);
        }
    }
}
