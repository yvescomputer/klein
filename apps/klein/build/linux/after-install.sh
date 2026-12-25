#!/bin/bash
# Replaces electron-builder's generic script, written for Debian and friends:
# /usr/bin/${executable} ships in the package itself, pacman's hooks refresh
# the desktop and icon caches, and Arch has no AppArmor profile to load.

# Chromium's sandbox needs the SUID helper only without user namespaces.
if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
    chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
else
    chmod 0755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
fi
