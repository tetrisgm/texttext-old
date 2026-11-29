# Codex skill inventory check

In **Agent instructions**, **Check TextText skills in Codex** opens the setup recipe. The local checker asks Codex CLI for the enabled skills in the current checkout and profile. It prints the known TextText plugin entries from that profile's marketplace cache. The browser keeps no copy of this local inventory.

Codex CLI 0.172.0 used a new profile and a disposable Git checkout. Before the public marketplace install, it reported zero enabled TextText skills. After installing `0.2.0+codex.20261129113600`, it reported all seven. Codex discovered a separate synthetic private skill in both runs and the checker omitted it from output. These were inventory requests without a model turn. Headless notebook verification exercised the setup link.

The startup hook receives checkout context and can run only after installation and trust. An absent hook provides no observation about the client's skill inventory. The explicit check works before installation and reports client discovery for the current checkout. It gives no evidence that an individual skill ran.
