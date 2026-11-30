use anyhow::{Context, Result, ensure};
use std::process::Stdio;
use uuid::Uuid;

pub struct DockerNetwork {
    name: String,
}

impl DockerNetwork {
    pub async fn create(prefix: &str) -> Result<Self> {
        let name = unique_name(prefix);
        run_docker(&["network", "create", &name])
            .await
            .with_context(|| format!("Failed to create docker network {name}"))?;
        Ok(Self { name })
    }

    pub fn name(&self) -> &str {
        &self.name
    }
}

impl Drop for DockerNetwork {
    fn drop(&mut self) {
        remove_docker_resource(&["network", "rm", &self.name], "network", &self.name);
    }
}

pub struct DockerVolume {
    name: String,
}

impl DockerVolume {
    pub async fn create(prefix: &str) -> Result<Self> {
        let name = unique_name(prefix);
        run_docker(&["volume", "create", &name])
            .await
            .with_context(|| format!("Failed to create docker volume {name}"))?;
        Ok(Self { name })
    }

    pub fn name(&self) -> &str {
        &self.name
    }
}

impl Drop for DockerVolume {
    fn drop(&mut self) {
        remove_docker_resource(&["volume", "rm", "-f", &self.name], "volume", &self.name);
    }
}

pub struct DockerContainer {
    name: String,
}

impl DockerContainer {
    pub async fn run(prefix: &str, args: &[String]) -> Result<Self> {
        let name = unique_name(prefix);
        let mut cmd = vec![
            "run".to_owned(),
            "--detach".to_owned(),
            "--name".to_owned(),
            name.clone(),
        ];
        cmd.extend(args.iter().cloned());

        let arg_refs: Vec<&str> = cmd.iter().map(String::as_str).collect();
        run_docker(&arg_refs)
            .await
            .with_context(|| format!("Failed to start docker container {name}"))?;

        Ok(Self { name })
    }

    pub async fn host_port(&self, container_port: u16) -> Result<u16> {
        let spec = format!("{container_port}/tcp");
        let stdout = run_docker(&["port", &self.name, &spec])
            .await
            .with_context(|| {
                format!(
                    "Failed to query mapped port {spec} for container {}",
                    self.name
                )
            })?;

        let first_line = stdout.lines().next().with_context(|| {
            format!("`docker port` returned no mapping for {} {spec}", self.name)
        })?;
        let (_, port_str) = first_line.trim().rsplit_once(':').with_context(|| {
            format!("Unexpected `docker port` output for {}: {first_line}", self.name)
        })?;
        port_str
            .parse::<u16>()
            .with_context(|| format!("Invalid port number in `docker port` output: {port_str}"))
    }

    pub async fn is_running(&self) -> bool {
        let Ok(stdout) = run_docker(&[
            "inspect",
            "--format",
            "{{.State.Running}}",
            &self.name,
        ])
        .await
        else {
            return false;
        };
        stdout.trim() == "true"
    }

    pub async fn logs_tail(&self, lines: usize) -> String {
        let tail = lines.to_string();
        let output = tokio::process::Command::new("docker")
            .args(["logs", "--tail", &tail, &self.name])
            .output()
            .await;
        let Ok(output) = output else {
            return String::from("<failed to collect docker logs>");
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        format!("{stdout}{stderr}")
    }
}

impl Drop for DockerContainer {
    fn drop(&mut self) {
        remove_docker_resource(&["rm", "-f", &self.name], "container", &self.name);
    }
}

fn remove_docker_resource(args: &[&str], kind: &str, name: &str) {
    let removed = std::process::Command::new("docker")
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if !removed.is_ok_and(|s| s.success()) {
        tracing::warn!(kind, name, "Failed to remove docker resource");
    }
}

fn unique_name(prefix: &str) -> String {
    let suffix = &Uuid::new_v4().simple().to_string()[..12];
    format!("{prefix}-{suffix}")
}

async fn run_docker(args: &[&str]) -> Result<String> {
    let output = tokio::process::Command::new("docker")
        .args(args)
        .output()
        .await
        .with_context(|| format!("Could not invoke `docker {}`", args.join(" ")))?;
    ensure!(
        output.status.success(),
        "`docker {}` failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr).trim()
    );
    String::from_utf8(output.stdout).context("`docker` output was not valid UTF-8")
}
