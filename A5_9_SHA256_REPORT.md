# A5.9 deploy label fix — file integrity report

Only HTML local JavaScript cache-bust strings changed (`a5-8` → `a5-9`); **no JavaScript source changed**. CSS URLs remain unchanged.

| File | SHA-256 before | SHA-256 after | Match |
|---|---|---|---|
| `buzzer-host.js` | `b0906ebfaa695eb812a912f352f6e105f7bb87a5cde7459cdc7954cf2c7ecbf9` | `b0906ebfaa695eb812a912f352f6e105f7bb87a5cde7459cdc7954cf2c7ecbf9` | YES |
| `buzzer-player.js` | `1de68e6546d408e245b73be3d3230e91aa13189a020be70576c20f13a4811be4` | `1de68e6546d408e245b73be3d3230e91aa13189a020be70576c20f13a4811be4` | YES |
| `buzzer-timing.js` | `6fcc890bb651b732f88704ba4e676229b6199ee7ddcd5bc525109b0b329c27c2` | `6fcc890bb651b732f88704ba4e676229b6199ee7ddcd5bc525109b0b329c27c2` | YES |

**Deploy verification still required:** GitHub Pages commit hash, actual response URLs, and live Firebase console rules are not verifiable from this local package.
