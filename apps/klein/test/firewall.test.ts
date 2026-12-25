import { describe, expect, it } from "vitest";
import { ufwAllowCommand, ufwDrops } from "../src/main/firewall.js";

const conf = "# /etc/ufw/ufw.conf\nENABLED=yes\nLOGLEVEL=low\n";
const defaults = 'IPV6=yes\nDEFAULT_INPUT_POLICY="DROP"\nDEFAULT_OUTPUT_POLICY="ACCEPT"\n';
/** Omarchy's stock rules: LocalSend and Docker's DNS. */
const omarchy = `*filter
:ufw-user-input - [0:0]
### RULES ###

### tuple ### allow udp 53317 0.0.0.0/0 any 0.0.0.0/0 in
-A ufw-user-input -p udp --dport 53317 -j ACCEPT

### tuple ### allow tcp 53317 0.0.0.0/0 any 0.0.0.0/0 in
-A ufw-user-input -p tcp --dport 53317 -j ACCEPT

### tuple ### allow udp 53 172.17.0.1 any 172.16.0.0/12 in
-A ufw-user-input -p udp -d 172.17.0.1 --dport 53 -s 172.16.0.0/12 -j ACCEPT

### END RULES ###
-A ufw-after-logging-input -j LOG --log-prefix "[UFW BLOCK] " -m limit --limit 3/min --limit-burst 10
`;
const withRule = (rule: string) => omarchy.replace("### END RULES ###", `${rule}\n\n### END RULES ###`);
const drops = (rules: string, files: Partial<{ conf: string; defaults: string }> = {}) =>
  ufwDrops({ conf, defaults, rules, ...files }, 12199, {
    address: "192.168.254.178",
    cidr: "192.168.254.178/24",
    interface: "wlan0",
  });

describe("ufwDrops", () => {
  it("drops the mobile port under Omarchy's stock rules", () => {
    expect(drops(omarchy)).toBe(true);
  });

  it("lets it in once a rule allows the port, a range or the whole subnet", () => {
    expect(drops(withRule("-A ufw-user-input -p tcp --dport 12199 -j ACCEPT"))).toBe(false);
    expect(drops(withRule("-A ufw-user-input -p tcp --dport 12199 -s 192.168.254.0/24 -j ACCEPT"))).toBe(false);
    expect(drops(withRule("-A ufw-user-input -p tcp -m multiport --dports 22,12000:13000 -j ACCEPT"))).toBe(false);
    expect(drops(withRule("-A ufw-user-input -s 192.168.0.0/16 -j ACCEPT"))).toBe(false);
    expect(drops(withRule("-A ufw-user-input -p tcp --dport 12199 -j ufw-user-limit-accept"))).toBe(false);
  });

  it("ignores rules for another port, another protocol or another address", () => {
    expect(drops(withRule("-A ufw-user-input -p udp --dport 12199 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -p tcp --dport 12198 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -p tcp -d 10.0.0.5 --dport 12199 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -p tcp --dport 12199 -j DROP"))).toBe(true);
  });

  it("ignores rules for another interface", () => {
    // `sudo ufw allow in on tailscale0`, from Tailscale's ufw guide.
    expect(drops(withRule("-A ufw-user-input -i tailscale0 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -i wlan0 -j ACCEPT"))).toBe(false);
    expect(drops(withRule("-A ufw-user-input -i wl+ -p tcp --dport 12199 -j ACCEPT"))).toBe(false);
    expect(drops(withRule("-A ufw-user-input -i eth+ -p tcp --dport 12199 -j ACCEPT"))).toBe(true);
  });

  it("ignores rules for only part of the subnet", () => {
    expect(drops(withRule("-A ufw-user-input -s 192.168.254.5 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -p tcp --dport 12199 -s 192.168.254.128/25 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -s 10.0.0.0/8 -j ACCEPT"))).toBe(true);
    expect(drops(withRule("-A ufw-user-input -s 0.0.0.0/0 -p tcp --dport 12199 -j ACCEPT"))).toBe(false);
  });

  it("says nothing when ufw is off or lets everything in", () => {
    expect(drops(omarchy, { conf: "ENABLED=no\n" })).toBe(false);
    expect(drops(omarchy, { defaults: 'DEFAULT_INPUT_POLICY="ACCEPT"\n' })).toBe(false);
    expect(drops(omarchy, { defaults: 'DEFAULT_INPUT_POLICY="REJECT"\n' })).toBe(true);
  });
});

describe("ufwAllowCommand", () => {
  it("opens the port to the local subnet only", () => {
    expect(ufwAllowCommand(12199, "192.168.254.178/24")).toBe(
      "sudo ufw allow from 192.168.254.0/24 to any port 12199 proto tcp comment 'Klein mobile'",
    );
    expect(ufwAllowCommand(12199, "10.1.2.3/16")).toBe(
      "sudo ufw allow from 10.1.0.0/16 to any port 12199 proto tcp comment 'Klein mobile'",
    );
  });

  it("falls back to the port alone for a host route", () => {
    expect(ufwAllowCommand(40047, "192.168.1.9/32")).toBe("sudo ufw allow 40047/tcp comment 'Klein mobile'");
  });
});
