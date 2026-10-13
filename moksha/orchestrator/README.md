# moksha-orchestrator

Turns a `config.toml` into a Docker Compose deployment of the Moksha web UI. That's it. It only writes files, it never runs anything.

## Usage

```sh
cargo build --release -p moksha-orchestrator  # build it from the commit you want to deploy
moksha-orchestrator --version                 # prints the version and that commit
moksha-orchestrator init                      # writes config.toml, mode 600
$EDITOR config.toml
moksha-orchestrator generate                  # writes deploy/
cd deploy && docker compose up --build -d
```
