Nodeira for Windows x64 (test build)

Extract the entire ZIP before opening Nodeira.exe. This build is unsigned.
It uses the same Rust editor and sync protocol as the Linux desktop.

Local notes
Open Nodeira.exe to start a local Personal vault. Your data stays under
%LOCALAPPDATA%\nodeira-native, separate from the extracted app.

Account sign-in (requires an account-enabled Go server)
Select Sign in and enter your trusted HTTPS server, username and password.
Sync automatically extends the session. Your password is not saved.
Select Account to switch or sign out. Each account has a separate offline
copy. Sign back in to sync pending edits. Sign-out on this PC leaves your
browser signed in. If offline, revoke the session in the web app later.
Keep %LOCALAPPDATA%\nodeira-notes private. It holds the account session.

Account > Export everything saves a ZIP of all synced vaults, files and
history. Sync pending changes first. This archive is unencrypted.

Legacy device file
1. Obtain a new device JSON specifically for this PC from your server
   administrator. Keep this file private. It grants access to your notes.
2. Close Nodeira and open Pair Nodeira.cmd. Select your device JSON,
   verify the HTTPS server address, and confirm. The app opens the
   paired profile at %LOCALAPPDATA%\nodeira-remote.
3. Use Nodeira.exe normally from now on. Wait for sync before editing.
   Local-only notes stay in their original profile and are never uploaded
   automatically. Use Nodeira.exe --local to reopen the local profile.

The device file is copied to %LOCALAPPDATA%\nodeira-notes\nodeira-device.json.
Keep it private and remove any transport copies after confirming sync.
To replace a revoked key for the same server, close Nodeira and run
Pair Nodeira.cmd with a newly issued file. Keep your local data directories.

Ctrl+Shift+N opens Quick capture inside Nodeira. PDF previews need
pdfinfo.exe and pdftoppm.exe (Poppler) on PATH. No Poppler binaries
are included. The app requires a graphics driver with OpenGL support.
