//! The FlyingFish router ruleset builder (own-nftables-lib epic, M5) — reproduces the logic
//! of the former rustables `apply_nftables`, built on our own `nft` encoder, and folds in the
//! native TCP MSS clamp (the `mssclamp` chain) that rustables could not express.
//!
//! Owns three tables — `flyingfish-filter` (inet), `flyingfish-nat4` (ip), `flyingfish-nat6`
//! (ip6) — and replaces them atomically each apply: delete the ones that currently exist (from
//! a GETTABLE dump) + add the desired set, in one batch, so foreign tables are untouched.

use crate::netlink::{Batch, NFPROTO_INET, NFPROTO_IPV4, NFPROTO_IPV6};
use crate::nft::{
    add_chain, add_rule, BaseChain, Rule, CT_STATE_ESTABLISHED, CT_STATE_RELATED, IPPROTO_TCP,
    IPPROTO_UDP, NF_ACCEPT, NF_INET_FORWARD, NF_INET_LOCAL_IN, NF_INET_POST_ROUTING,
    NF_INET_PRE_ROUTING, NF_IP_PRI_FILTER, NF_IP_PRI_MANGLE, NF_IP_PRI_NAT_DST, NF_IP_PRI_NAT_SRC,
};
use std::net::IpAddr;

pub const FILTER_TABLE: &str = "flyingfish-filter";
pub const NAT4_TABLE: &str = "flyingfish-nat4";
pub const NAT6_TABLE: &str = "flyingfish-nat6";

/// One LAN interface + its own NAT settings.
pub struct LanNat {
    pub name: String,
    pub nat44: bool,
    /// `off` | `nat66` | `pd-server`.
    pub ipv6_mode: String,
}

/// One resolved inbound rule (port forward / firewall pinhole).
pub struct PortForward {
    pub proto: String,
    pub family: String,
    pub wan_port: u16,
    pub wan_port_end: u16,
    pub target_type: String,
    pub host: String,
    pub host_port: u16,
    pub in_interface: String,
}

impl PortForward {
    fn is_range(&self) -> bool {
        self.wan_port_end > self.wan_port
    }
    /// DNAT target port: the explicit host port, or the WAN port when 0.
    fn host_port(&self) -> u16 {
        if self.host_port > 0 {
            self.host_port
        } else {
            self.wan_port
        }
    }
    fn proto_num(&self) -> u8 {
        if self.proto == "udp" {
            IPPROTO_UDP
        } else {
            IPPROTO_TCP
        }
    }
    /// The ingress interface the rule is scoped to: its own, else the global WAN, else none.
    fn iface<'a>(&'a self, wan: &'a str) -> &'a str {
        if self.in_interface.is_empty() {
            wan
        } else {
            &self.in_interface
        }
    }
}

fn filter_chain(hook: u32, prio: i32) -> Option<BaseChain> {
    Some(BaseChain { hooknum: hook, priority: prio, policy: NF_ACCEPT, chain_type: "filter" })
}
fn nat_chain(hook: u32, prio: i32) -> Option<BaseChain> {
    Some(BaseChain { hooknum: hook, priority: prio, policy: NF_ACCEPT, chain_type: "nat" })
}

/// Scope a rule to an ingress interface when non-empty.
fn scope_iiface(r: &mut Rule, iface: &str) {
    if !iface.is_empty() {
        r.iifname(iface);
    }
}

/// Match a destination port, single or inclusive range.
fn scope_dport(r: &mut Rule, proto: u8, start: u16, end: u16) {
    if end > start {
        r.dport_range(proto, start, end);
    } else {
        r.dport(proto, start);
    }
}

/// Build the complete router batch. `existing` is the GETTABLE dump `(family, name)` list used
/// to delete our own tables that currently exist (atomic replace).
pub fn build_router_batch(
    wan: &str,
    lans: &[LanNat],
    forward: bool,
    forwards: &[PortForward],
    existing: &[(u8, String)],
) -> Result<Vec<u8>, String> {
    let mut b = Batch::new();
    let has_wan = !wan.is_empty();

    // Atomic replace: delete only our tables that currently exist, with their real family.
    let ours = [FILTER_TABLE, NAT4_TABLE, NAT6_TABLE];
    for (family, name) in existing {
        if ours.contains(&name.as_str()) {
            b.table(false, *family, name);
        }
    }

    // ---- filter table (inet) -----------------------------------------------------------
    b.table(true, NFPROTO_INET, FILTER_TABLE);

    add_chain(&mut b, NFPROTO_INET, FILTER_TABLE, "forward", filter_chain(NF_INET_FORWARD, NF_IP_PRI_FILTER));

    if has_wan {
        // return traffic of LAN/router-initiated flows
        let mut r = Rule::new();
        r.iifname(wan).ct_state(CT_STATE_ESTABLISHED | CT_STATE_RELATED).accept();
        add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "forward", &r);

        // explicitly forwarded ports (matched by their post-DNAT destination host)
        for fwd in forwards.iter().filter(|f| f.target_type == "host") {
            let host: IpAddr = fwd.host.parse().map_err(|_| format!("invalid forward host: {}", fwd.host))?;
            let proto = fwd.proto_num();
            let mut r = Rule::new();
            scope_iiface(&mut r, fwd.iface(wan));
            match host {
                IpAddr::V4(a) => r.daddr4(a),
                IpAddr::V6(a) => r.daddr6(a),
            };
            if fwd.is_range() {
                scope_dport(&mut r, proto, fwd.wan_port, fwd.wan_port_end);
            } else {
                r.dport(proto, fwd.host_port());
            }
            r.accept();
            add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "forward", &r);
        }

        // drop the rest of new WAN->LAN (per LAN, leaving Docker/foreign forwarding alone)
        for lan in lans {
            let mut r = Rule::new();
            r.iifname(wan).oifname(&lan.name).drop();
            add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "forward", &r);
        }
    }

    // routing OFF: also block new LAN->WAN
    if !forward && has_wan {
        for lan in lans {
            let mut r = Rule::new();
            r.iifname(&lan.name).oifname(wan).drop();
            add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "forward", &r);
        }
    }

    // native MSS clamp — own forward-hook chain at mangle priority (runs before the filter
    // chain). Harmless when no path MTU is smaller; fixes the PMTUD black hole when it is.
    add_chain(&mut b, NFPROTO_INET, FILTER_TABLE, "mssclamp", filter_chain(NF_INET_FORWARD, NF_IP_PRI_MANGLE));
    {
        let mut r = Rule::new();
        r.mss_clamp();
        add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "mssclamp", &r);
    }

    // input firewall: protect the router's own services
    add_chain(&mut b, NFPROTO_INET, FILTER_TABLE, "input", filter_chain(NF_INET_LOCAL_IN, NF_IP_PRI_FILTER));
    {
        let mut r = Rule::new();
        r.ct_state(CT_STATE_ESTABLISHED).accept();
        add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "input", &r);

        let mut r = Rule::new();
        r.iifname("lo").accept();
        add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "input", &r);
    }
    if has_wan {
        for port in [68u16, 546u16] {
            let mut r = Rule::new();
            r.iifname(wan).dport(IPPROTO_UDP, port).accept();
            add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "input", &r);
        }
        // router-target pinholes BEFORE the blanket drops
        for fwd in forwards.iter().filter(|f| f.target_type == "router") {
            let mut r = Rule::new();
            scope_iiface(&mut r, fwd.iface(wan));
            scope_dport(&mut r, fwd.proto_num(), fwd.wan_port, fwd.wan_port_end);
            r.accept();
            add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "input", &r);
        }
        for proto in [IPPROTO_TCP, IPPROTO_UDP] {
            let mut r = Rule::new();
            r.iifname(wan).l4proto(proto).drop();
            add_rule(&mut b, NFPROTO_INET, FILTER_TABLE, "input", &r);
        }
    }

    // ---- NAT44 -------------------------------------------------------------------------
    let nat4_masq: Vec<&str> = if has_wan {
        lans.iter().filter(|l| l.nat44).map(|l| l.name.as_str()).collect()
    } else {
        Vec::new()
    };
    let nat4_dnat: Vec<&PortForward> =
        forwards.iter().filter(|f| f.target_type == "host" && f.family == "ipv4").collect();
    if !nat4_masq.is_empty() || !nat4_dnat.is_empty() {
        add_nat_table(&mut b, NAT4_TABLE, NFPROTO_IPV4, wan, &nat4_masq, &nat4_dnat)?;
    }

    // ---- NAT66 -------------------------------------------------------------------------
    let nat6_masq: Vec<&str> = if has_wan {
        lans.iter()
            .filter(|l| l.ipv6_mode == "nat66" || l.ipv6_mode == "pd-server")
            .map(|l| l.name.as_str())
            .collect()
    } else {
        Vec::new()
    };
    let nat6_dnat: Vec<&PortForward> =
        forwards.iter().filter(|f| f.target_type == "host" && f.family == "ipv6").collect();
    if !nat6_masq.is_empty() || !nat6_dnat.is_empty() {
        add_nat_table(&mut b, NAT6_TABLE, NFPROTO_IPV6, wan, &nat6_masq, &nat6_dnat)?;
    }

    Ok(b.finish())
}

fn add_nat_table(
    b: &mut Batch,
    name: &str,
    family: u8,
    wan: &str,
    masq_lans: &[&str],
    dnat_forwards: &[&PortForward],
) -> Result<(), String> {
    b.table(true, family, name);

    add_chain(b, family, name, "postrouting", nat_chain(NF_INET_POST_ROUTING, NF_IP_PRI_NAT_SRC));
    for lan in masq_lans {
        let mut r = Rule::new();
        r.iifname(lan).oifname(wan).masquerade();
        add_rule(b, family, name, "postrouting", &r);
    }

    if !dnat_forwards.is_empty() {
        add_chain(b, family, name, "prerouting", nat_chain(NF_INET_PRE_ROUTING, NF_IP_PRI_NAT_DST));
        for fwd in dnat_forwards {
            let host: IpAddr = fwd.host.parse().map_err(|_| format!("invalid forward host: {}", fwd.host))?;
            let addr_bytes = match host {
                IpAddr::V4(a) => a.octets().to_vec(),
                IpAddr::V6(a) => a.octets().to_vec(),
            };
            let proto = fwd.proto_num();
            let mut r = Rule::new();
            scope_iiface(&mut r, fwd.iface(wan));
            if fwd.is_range() {
                scope_dport(&mut r, proto, fwd.wan_port, fwd.wan_port_end);
                r.dnat(family, &addr_bytes, None);
            } else {
                r.dport(proto, fwd.wan_port);
                r.dnat(family, &addr_bytes, Some(fwd.host_port()));
            }
            add_rule(b, family, name, "prerouting", &r);
        }
    }

    Ok(())
}
