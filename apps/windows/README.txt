Monica Rust for Windows x64 (preview)

1. Extract the entire ZIP to a local folder. Keep the files and folders together.
   Use Windows 10/11 x64 with .NET Framework 4.8 and the Microsoft Visual C++
   v14 x64 runtime (https://aka.ms/vs/17/release/vc_redist.x64.exe).
2. Double-click Monica Rust.exe as your normal Windows user. Allow extra time
   on the first launch for PostgreSQL setup and database migrations.
3. In the console, enter your email and a new local password (12 to 512
   characters) twice. The password is hidden. No email is sent.
4. Sign in using this account in the browser. If it did not open, copy the
   loopback URL printed in the console. Leave the console open while using Monica.
5. To quit, press Enter or Ctrl+C in that console. Wait for it to finish before
   upgrading, moving the program, or shutting down Windows.

Your data stays under %LOCALAPPDATA%\Monica Rust. The database and media are
separate from the application. The keys.dat file is protected with Windows
DPAPI for your Windows account. Keep the entire data directory together.
Back it up while Monica is stopped. Do not remove keys.dat or assume that
copying it alone to another Windows account will restore your data.

To upgrade, quit the old version and extract the new ZIP to a fresh folder.
Do not run two copies at once. The launcher prefers port 17494 and remembers
an alternate port if needed. PostgreSQL and the Web server use loopback only.
Use a trusted personal computer. The setup endpoint accepts the first local
account until initialization is complete.

This build includes the Rust server, browser interface and PostgreSQL 16.
It does not include the macOS menu bar, Apple Contacts or Messages access,
or bundled Chatlog, Instagram, LinkedIn, WhatsApp or FFmpeg helpers.

Troubleshooting
- If startup fails, check that the ZIP was fully extracted and the runtime
  prerequisites are installed. Check %LOCALAPPDATA%\Monica Rust\postgres.log.
- To test the package without using your regular account or database, run
  "Monica Rust.exe" --smoke-test in a command prompt in this folder.
  It uses a temporary directory and a synthetic account, verifies a restart
  and login, then stops both processes and removes its temporary data.

Building from a clean release checkout on Windows x64
Install the MSVC Rust toolchain, Visual Studio C++ Build Tools, Node.js 22
and Python 3.12 or later. Run these commands at the repository root.
  cargo build --locked --release -p monica-server
  npm ci --prefix apps/web
  npm run build --prefix apps/web
  python apps/windows/package.py
The packaging script verifies the pinned PostgreSQL download, compiles
the .NET launcher and runs the smoke test from a fresh extraction.
