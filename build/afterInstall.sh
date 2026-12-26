#!/bin/bash
# Runs as root after a deb install or upgrade, or a pacman install, so $USER is not the person installing.
# electron-builder replaces "$" + "{name}" (letters only) in this file when building.

app_dir=/opt/aymusic

# SUDO_UID: sudo apt/dpkg/pacman. PKEXEC_UID: pkexec.
# PACKAGEKIT_CALLER_UID: graphical installers using PackageKit.
install_uid="${SUDO_UID:-${PKEXEC_UID:-$PACKAGEKIT_CALLER_UID}}"

# Remove the access given by earlier versions, which made the files writable too. Some also made the
# user own the folder, and an upgrade keeps the owner
chown root:root "$app_dir"
find "$app_dir" ! -type l -execdir setfacl -P -b {} +

# With user namespaces the app does not use chrome-sandbox, so it needs no setuid bit and the app
# can update it like any other file. The bit stays where they are turned off (hardened kernels)
# or restricted (Ubuntu 23.10 and later): there the updater sets it up again after an update
read_setting() { cat "/proc/sys/$1" 2>/dev/null; }
if [ "$(read_setting kernel/unprivileged_userns_clone)" != 0 ] &&
  [ "$(read_setting user/max_user_namespaces)" != 0 ] &&
  [ "$(read_setting kernel/apparmor_restrict_unprivileged_userns)" != 1 ]; then
  find "$app_dir" -maxdepth 1 -name chrome-sandbox -type f -execdir chmod 0755 {} +
fi

# Folders only: the updater can replace their files. The files stay as the package installed them.
# The app folder comes last (-depth) and nothing deeper than its subfolders is touched: until then
# only root can write in it, so no program can swap a subfolder for a link to a system folder
if [ -n "$install_uid" ] && [ "$install_uid" != 0 ]; then
  find "$app_dir" -depth -maxdepth 1 -type d -execdir setfacl -P -m "u:$install_uid:rwx,d:u:$install_uid:rwx" {} +
else
  echo "Installing user not found: AyMusic will ask for a password to update itself."
fi

# link the binary to /usr/local/bin
ln -sf "$app_dir/aymusic" /usr/local/bin/aymusic
echo "After install script executed successfully."
