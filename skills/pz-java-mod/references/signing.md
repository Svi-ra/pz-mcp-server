# Signing a jar for ZombieBuddy

ZombieBuddy asks the player to approve every new jar. A signed jar shows its author, and a player who trusts that author
is not asked again for later versions. Upstream: [ModSigning.md](https://github.com/zed-0xff/ZombieBuddy/blob/master/doc/ModSigning.md),
[zb-gradle-plugin](https://github.com/zed-0xff/zb-gradle-plugin).

- `<Mod>.jar.zbs` lies next to `<Mod>.jar`: Ed25519 over `ZBS:<SteamID64>:<sha256 of the jar>`. Each rebuild needs a new
  one, so let the assemble task depend on `signJarZBS` and copy both files together.
- The Gradle plugin `io.github.zed-0xff.zb-gradle-plugin` reads `zbsSteamID64` and `zbsPrivateKeyFile` from
  `gradle.properties`, which stays out of git. **Never commit the private key or put it into the mod folder**; the user
  keeps an offline copy.
- On the Workshop the signer must be the uploader.

## Where players' games find the public key

1. ZombieBuddy's `authors.json`: a pull request that adds only `authors/<name>.json` (`authors.json` is generated).
2. The author's public Steam profile summary, as `JavaModZBS:<64 hex>`.

**Get into the registry before shipping a signature.** With the profile alone, a player whose game cannot reach
steamcommunity.com gets "invalid ZBS" and the mod is blocked, which is worse than unsigned (the usual prompt).

A report of "invalid ZBS": ask for `console.txt` and find `ZBS verification invalid ... detailedMessage=`. A network or
HTTP error means the key could not be fetched, not that the file is bad.

The approval prompt belongs to the user. Never click it for them.
