"""Render a self-contained Compose document without reading host service secrets."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import urlsplit


def check_upgrade(previous, candidate):
    if previous["name"] != candidate["name"]:
        raise ValueError("Keep the existing Compose project name for a TrueNAS upgrade")
    for volume in ("pgdata", "redisdata"):
        if previous["volumes"][volume] != candidate["volumes"][volume]:
            raise ValueError(f"Keep the existing {volume} dataset binding for a TrueNAS upgrade")
    for service in ("postgres", "redis", "migrate", "api"):
        if previous["services"][service]["env_file"] != candidate["services"][service]["env_file"]:
            raise ValueError(f"Keep the existing {service} env-file path for a TrueNAS upgrade")
    for service in ("postgres", "redis"):
        for field in ("image", "volumes"):
            if previous["services"][service][field] != candidate["services"][service][field]:
                raise ValueError(f"Keep the existing {service} image and mounts for a Monet release upgrade")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=("nginx", "truenas"))
    parser.add_argument("settings", type=Path, help="Compose interpolation settings file")
    parser.add_argument("env_dir", type=Path, help="absolute service env directory on the deployment host")
    parser.add_argument("--upgrade-from", type=Path, help="previously deployed TrueNAS manifest from this renderer")
    parser.add_argument("--datastores", "--truenas-datastores", dest="datastores", choices=("public", "redhat"),
                        default="public", help="database image family to use (default: public Docker Hub images)")
    args = parser.parse_args()
    if not args.env_dir.is_absolute() or "$" in str(args.env_dir):
        parser.error("env_dir must be an absolute path without dollar signs")
    if args.upgrade_from and args.target != "truenas":
        parser.error("--upgrade-from is for TrueNAS")

    deploy = Path(__file__).resolve().parent
    compose_files = ["compose.base.yaml", f"compose.{args.target}.yaml"]
    if args.datastores == "redhat":
        compose_files.append("compose.redhat.yaml")
    services = ("postgres", "redis", "migrate", "api")
    with tempfile.TemporaryDirectory() as directory:
        # Some Compose versions merge env_file values into config output even
        # with --no-env-resolution. Give Compose only empty files to resolve.
        for service in services:
            (Path(directory) / f"{service}.env").touch()
        result = subprocess.run(
            [
                "docker", "compose", "--env-file", str(args.settings),
                *(item for file in compose_files for item in ("-f", str(deploy / file))),
                "config", "--no-env-resolution", "--no-normalize", "--format", "json",
            ],
            env={**os.environ, "MONET_ENV_DIR": directory},
            check=True,
            stdout=subprocess.PIPE,
            text=True,
        )
        manifest = json.loads(result.stdout)

    for service in services:
        manifest["services"][service]["env_file"] = [str(args.env_dir / f"{service}.env")]
    if args.target == "truenas":
        try:
            origin = urlsplit(manifest["services"]["api"]["environment"]["WEB_ORIGIN"])
            if (origin.scheme not in ("http", "https") or not origin.hostname or origin.username is not None
                    or origin.path or origin.query or origin.fragment):
                raise ValueError
            port = origin.port or (443 if origin.scheme == "https" else 80)
        except ValueError:
            parser.error("WEB_ORIGIN must be an HTTP or HTTPS origin without a trailing slash")
        manifest["x-portals"] = [{
            "name": "Web UI", "scheme": origin.scheme, "host": origin.hostname,
            "port": port, "path": "/",
        }]
    if args.upgrade_from:
        try:
            check_upgrade(json.loads(args.upgrade_from.read_text()), manifest)
        except (OSError, json.JSONDecodeError, KeyError, TypeError):
            parser.error("use the previous manifest file saved from this renderer")
        except ValueError as error:
            parser.error(str(error))
    # JSON is valid YAML and avoids a dependency just to serialize the Compose model.
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
