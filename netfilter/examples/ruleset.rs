//! M3 verification: reproduce (via our own lib) the exact reference ruleset captured from
//! `nft --debug=netlink`, then confirm it in a rootless netns:
//!
//!   cargo build --example ruleset
//!   unshare -rn bash -c './target/debug/examples/ruleset && nft list ruleset'
//!
//! Compare the printed ruleset to the reference syntax (same chains, matches, verdicts, NAT).

use flyingfish_netfilter::netlink::{Batch, NFPROTO_INET, NFPROTO_IPV4};
use flyingfish_netfilter::nft::{
    add_chain, add_rule, BaseChain, Rule, CT_STATE_ESTABLISHED, CT_STATE_RELATED, IPPROTO_TCP,
    IPPROTO_UDP, NF_ACCEPT, NF_INET_FORWARD, NF_INET_LOCAL_IN, NF_INET_POST_ROUTING,
    NF_INET_PRE_ROUTING, NF_IP_PRI_FILTER, NF_IP_PRI_NAT_DST, NF_IP_PRI_NAT_SRC,
};
use flyingfish_netfilter::socket;
use std::net::Ipv4Addr;

fn filter(hooknum: u32, priority: i32) -> Option<BaseChain> {
    Some(BaseChain { hooknum, priority, policy: NF_ACCEPT, chain_type: "filter" })
}
fn nat(hooknum: u32, priority: i32) -> Option<BaseChain> {
    Some(BaseChain { hooknum, priority, policy: NF_ACCEPT, chain_type: "nat" })
}

fn main() {
    let mut b = Batch::new();

    // table inet flyingfish-filter
    b.table(true, NFPROTO_INET, "flyingfish-filter");
    add_chain(&mut b, NFPROTO_INET, "flyingfish-filter", "forward", filter(NF_INET_FORWARD, NF_IP_PRI_FILTER));
    add_chain(&mut b, NFPROTO_INET, "flyingfish-filter", "input", filter(NF_INET_LOCAL_IN, NF_IP_PRI_FILTER));

    // forward: established/related accept; a host-forward accept; LAN-block drop
    let mut r = Rule::new();
    r.iifname("eth0").ct_state(CT_STATE_ESTABLISHED | CT_STATE_RELATED).accept();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "forward", &r);

    let mut r = Rule::new();
    r.iifname("eth0").daddr4(Ipv4Addr::new(192, 168, 50, 10)).dport(IPPROTO_TCP, 8096).accept();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "forward", &r);

    let mut r = Rule::new();
    r.iifname("eth0").oifname("eth1").drop();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "forward", &r);

    // input: established accept; lo accept; DHCP udp/68; tcp/443 pinhole; drop WAN tcp
    let mut r = Rule::new();
    r.ct_state(CT_STATE_ESTABLISHED).accept();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "input", &r);

    let mut r = Rule::new();
    r.iifname("lo").accept();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "input", &r);

    let mut r = Rule::new();
    r.iifname("eth0").dport(IPPROTO_UDP, 68).accept();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "input", &r);

    let mut r = Rule::new();
    r.iifname("eth0").dport(IPPROTO_TCP, 443).accept();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "input", &r);

    let mut r = Rule::new();
    r.iifname("eth0").l4proto(IPPROTO_TCP).drop();
    add_rule(&mut b, NFPROTO_INET, "flyingfish-filter", "input", &r);

    // table ip flyingfish-nat4
    b.table(true, NFPROTO_IPV4, "flyingfish-nat4");
    add_chain(&mut b, NFPROTO_IPV4, "flyingfish-nat4", "postrouting", nat(NF_INET_POST_ROUTING, NF_IP_PRI_NAT_SRC));
    add_chain(&mut b, NFPROTO_IPV4, "flyingfish-nat4", "prerouting", nat(NF_INET_PRE_ROUTING, NF_IP_PRI_NAT_DST));

    let mut r = Rule::new();
    r.iifname("eth1").oifname("eth0").masquerade();
    add_rule(&mut b, NFPROTO_IPV4, "flyingfish-nat4", "postrouting", &r);

    let mut r = Rule::new();
    r.iifname("eth0").dport(IPPROTO_TCP, 8096).dnat(NFPROTO_IPV4, &Ipv4Addr::new(192, 168, 50, 10).octets(), Some(8096));
    add_rule(&mut b, NFPROTO_IPV4, "flyingfish-nat4", "prerouting", &r);

    let bytes = b.finish();
    match socket::apply(&bytes) {
        Ok(()) => println!("OK: kernel accepted the full ruleset batch"),
        Err(e) => {
            eprintln!("FAIL: kernel rejected the batch: {e}");
            std::process::exit(1);
        }
    }
}
