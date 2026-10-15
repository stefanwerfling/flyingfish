//! M5a verification: create a couple of tables, then read them back via the GETTABLE dump.
//!   unshare -rn ./target/debug/examples/dump

use flyingfish_netfilter::netlink::{Batch, NFPROTO_INET, NFPROTO_IPV4, NFPROTO_IPV6};
use flyingfish_netfilter::socket;

fn main() {
    let mut b = Batch::new();
    b.table(true, NFPROTO_INET, "flyingfish-filter");
    b.table(true, NFPROTO_IPV4, "flyingfish-nat4");
    b.table(true, NFPROTO_IPV6, "flyingfish-nat6");
    socket::apply(&b.finish()).expect("apply");

    let tables = socket::list_tables().expect("list_tables");
    println!("dump returned {} tables:", tables.len());
    for (family, name) in &tables {
        println!("  family={family} name={name}");
    }
}
