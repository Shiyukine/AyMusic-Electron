"""Builds the folder to upload to the update server from the files of a build.

usage: python3 build/stage_update.py <folder with the build files> <new output folder>

The output holds Updates/<channel>/<files> and update_<channel>.json, which is
what update.js downloads. Only the files listed in a manifest are copied, and
each one must have the hash the manifest gives.
"""
import glob
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

# manifest made by the build, channel the app asks for,
# package holding the files, folder of the app inside that package
CHANNELS = [
    ("update_windows.json", "windows", "*-win-x64.zip", "."),
    ("update_windows-arm64.json", "windows-arm64", "*-win-arm64.zip", "."),
    ("update_linux.json", "linux", "*-amd64.deb", "opt/*"),
    ("update_linux-arm64.json", "linux-arm64", "*-arm64.deb", "opt/*"),
    ("update_mac-universal.json", "macos", "*-universal-mac.zip", "*.app/Contents"),
]


def find(folder, pattern):
    matches = glob.glob(os.path.join(folder, pattern))
    if len(matches) != 1:
        sys.exit("expected one %s in %s, found %d" % (pattern, folder, len(matches)))
    return matches[0]


def extract(package, folder):
    if package.endswith(".deb"):
        subprocess.run(["dpkg-deb", "-x", package, folder], check=True)
    else:
        subprocess.run(["unzip", "-q", package, "-d", folder], check=True)


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def stage(build, site):
    for manifest, channel, pattern, inside in CHANNELS:
        manifest_path = find(build, manifest)
        with open(manifest_path) as f:
            files = json.load(f)
        files.pop("***INFOS***", None)
        with tempfile.TemporaryDirectory() as tmp:
            extract(find(build, pattern), tmp)
            root = find(tmp, inside)
            for name, expected in files.items():
                source = os.path.join(root, name)
                if not os.path.isfile(source) or sha256(source) != expected:
                    sys.exit("%s: %s is missing or differs from the manifest" % (channel, name))
                target = os.path.join(site, "Updates", channel, name)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                shutil.copyfile(source, target)
        shutil.copyfile(manifest_path, os.path.join(site, "update_%s.json" % channel))
        print("%s: %d files" % (channel, len(files)))


if __name__ == "__main__":
    os.umask(0o022)  # the web server must be able to read what we upload
    stage(sys.argv[1], sys.argv[2])
