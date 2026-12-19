// Build with .NET Framework 4.x csc.exe, /platform:x64, System.Security and System.Web.Extensions.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

static class Launcher
{
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string PgCtl = Path.Combine(Root, @"postgres\bin\pg_ctl.exe");
    static volatile bool cancelled;
    static string data;

    static string RandomHex()
    {
        byte[] bytes = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        return BitConverter.ToString(bytes).Replace("-", "");
    }

    static ProcessStartInfo Child(string file, string args)
    {
        var child = new ProcessStartInfo(file, args) {
            WorkingDirectory = data, UseShellExecute = false, CreateNoWindow = true
        };
        foreach (string key in Environment.GetEnvironmentVariables().Keys)
            if (key.StartsWith("MONICA_", StringComparison.OrdinalIgnoreCase) ||
                key.StartsWith("PG", StringComparison.OrdinalIgnoreCase))
                child.EnvironmentVariables.Remove(key);
        return child;
    }

    static void Run(ProcessStartInfo command)
    {
        // Do not wait on a pipe inherited by a long-lived PostgreSQL child.
        command.RedirectStandardError = command.FileName != PgCtl;
        using (var process = Process.Start(command)) {
            string error = command.RedirectStandardError ? process.StandardError.ReadToEnd() : "";
            process.WaitForExit();
            if (process.ExitCode != 0)
                throw new Exception(Path.GetFileName(command.FileName) + " failed (" + process.ExitCode + "). " + error.Trim());
        }
    }

    static int FreePort(int preferred)
    {
        var listener = new TcpListener(IPAddress.Loopback, preferred);
        listener.ExclusiveAddressUse = true;
        try {
            listener.Start();
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        } catch (SocketException) {
            if (preferred == 0) throw;
            return FreePort(0);
        } finally { listener.Stop(); }
    }

    static string Request(string url, string token = null, object payload = null)
    {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Proxy = null;
        req.AllowAutoRedirect = false;
        req.Timeout = req.ReadWriteTimeout = 10000;
        if (token != null) req.Headers["Authorization"] = "Bearer " + token;
        if (payload != null) {
            req.Method = "POST";
            req.ContentType = "application/json";
            byte[] body = Encoding.UTF8.GetBytes(Json.Serialize(payload));
            req.ContentLength = body.Length;
            using (var stream = req.GetRequestStream()) stream.Write(body, 0, body.Length);
        }
        using (var response = (HttpWebResponse)req.GetResponse())
        using (var input = new StreamReader(response.GetResponseStream())) {
            if (response.StatusCode != HttpStatusCode.OK) throw new Exception("Unexpected HTTP status.");
            return input.ReadToEnd();
        }
    }

    static string[] Prepare()
    {
        const string keys = "keys.dat";
        if (!File.Exists(keys)) {
            if (Directory.Exists("db")) throw new Exception("Cannot find the original keys.dat for this database.");
            var bytes = Encoding.ASCII.GetBytes(RandomHex() + ":" + RandomHex());
            File.WriteAllBytes(keys + ".tmp", ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser));
            File.Move(keys + ".tmp", keys);
        }
        string[] secrets = Encoding.ASCII.GetString(ProtectedData.Unprotect(
            File.ReadAllBytes(keys), null, DataProtectionScope.CurrentUser)).Split(':');
        if (!Directory.Exists("db")) {
            const string password = "init-password.tmp";
            try {
                File.WriteAllText(password, secrets[0] + "\n", Encoding.ASCII);
                Run(Child(Path.Combine(Root, @"postgres\bin\initdb.exe"),
                    "-D db -U monica --encoding=UTF8 --locale=C --auth=scram-sha-256 --pwfile=" + password));
            } finally { File.Delete(password); }
        }
        if (File.ReadAllText(@"db\PG_VERSION").Trim() != "16") throw new Exception("Expected PostgreSQL 16.");
        Directory.CreateDirectory("media");
        return secrets;
    }

    static bool DatabaseStopped()
    {
        using (var status = Process.Start(Child(PgCtl, "status -D db"))) {
            status.WaitForExit();
            // pg_ctl status returns 3 when no server is running. Refuse to
            // start if the cluster is busy or its state cannot be determined.
            return status.ExitCode == 3;
        }
    }

    static bool OwnsDatabase(int port)
    {
        // The instance lock covers startup and cleanup. Check our data
        // directory's pid file and the loopback port allocated for this run.
        string[] lines;
        try { lines = File.ReadAllLines(@"db\postmaster.pid"); }
        catch (FileNotFoundException) { return false; }
        return lines.Length >= 4 && lines[3] == port.ToString();
    }

    // The hidden host owns both children and the exclusive lock. Even if the user
    // closes the front console, EOF on the private pipe triggers orderly shutdown.
    static void Host()
    {
        using (File.Open("instance.lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {
            string[] secrets = Prepare();
            int pg = FreePort(0);
            if (!DatabaseStopped()) throw new Exception("The Monica database is already running or unavailable.");
            try {
                // pg_ctl can time out while PostgreSQL continues recovery.
                Run(Child(PgCtl, "start -w -t 90 -D db -l postgres.log -o \"-h 127.0.0.1 -p " + pg + " -c wal_level=logical\""));
                int preferred = File.Exists("port") ? int.Parse(File.ReadAllText("port")) : 17494;
                int port = FreePort(preferred);
                string origin = "http://127.0.0.1:" + port;
                string control = RandomHex();
                var cmd = Child(Path.Combine(Root, "monica-server.exe"), "migrate");
                var env = cmd.EnvironmentVariables;
                env["MONICA_DATABASE_URL"] = "postgresql://monica:" + secrets[0] + "@127.0.0.1:" + pg + "/postgres";
                env["MONICA_SESSION_SECRET"] = secrets[1];
                env["MONICA_CONTROL_TOKEN"] = control;
                env["MONICA_MEDIA_ROOT"] = Path.Combine(data, "media");
                env["MONICA_WEB_ROOT"] = Path.Combine(Root, "web");
                env["MONICA_ORIGIN"] = origin;
                env["MONICA_ADAPTERS_ENABLED"] = "false";
                Run(cmd);
                cmd.RedirectStandardError = false;
                cmd.Arguments = "serve --listen 127.0.0.1:" + port;
                cmd.RedirectStandardInput = cmd.RedirectStandardOutput = true;
                env["MONICA_EXIT_ON_STDIN_EOF"] = "1";
                using (var server = Process.Start(cmd)) {
                    try {
                        // Never let server logs fill the console control pipe.
                        server.BeginOutputReadLine();
                        var timer = Stopwatch.StartNew();
                        for (;;) {
                            if (server.HasExited) throw new Exception("Monica server stopped during startup.");
                            try {
                                if (Request(origin + "/api/v1/ready").Contains("\"ready\"")) break;
                            } catch (WebException) { }
                            if (timer.Elapsed.TotalSeconds > 60) throw new Exception("Server readiness timed out.");
                            Thread.Sleep(200);
                        }
                        var account = Json.Deserialize<Dictionary<string, string>>(Request(origin + "/internal/account", control));
                        File.WriteAllText("port", port.ToString());
                        Console.WriteLine("READY " + port + (account["email"] == null ? " new" : " existing"));
                        var done = Task.Factory.StartNew(() => Console.ReadLine());
                        while (!done.Wait(500))
                            if (server.HasExited) throw new Exception("Monica server exited unexpectedly.");
                    } finally {
                        server.StandardInput.Close();
                        if (!server.WaitForExit(130000)) {
                            server.Kill();
                            server.WaitForExit();
                            throw new Exception("Server shutdown timed out.");
                        }
                        if (server.ExitCode != 0) throw new Exception("Monica server failed (" + server.ExitCode + ").");
                    }
                }
            } finally {
                if (OwnsDatabase(pg))
                    Run(Child(PgCtl, "stop -m fast -w -t 90 -D db"));
            }
        }
    }

    static string Prompt(string label, bool secret)
    {
        Console.Write(label);
        var text = new StringBuilder();
        while (!cancelled) {
            if (!Console.KeyAvailable) { Thread.Sleep(50); continue; }
            ConsoleKeyInfo k = Console.ReadKey(true);
            if (k.Key == ConsoleKey.Enter) { Console.WriteLine(); return text.ToString(); }
            if (k.Key == ConsoleKey.Backspace && text.Length > 0) {
                text.Length--;
                if (!secret) Console.Write("\b \b");
            } else if (!char.IsControl(k.KeyChar)) {
                text.Append(k.KeyChar);
                if (!secret) Console.Write(k.KeyChar);
            }
        }
        throw new OperationCanceledException();
    }

    static bool ValidEmail(string email)
    {
        // Only accept addresses that can be submitted by the browser login form.
        const string label = @"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?";
        return email.Length <= 320 && System.Text.RegularExpressions.Regex.IsMatch(email,
            @"^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@" + label + @"(?:\." + label + @")+$");
    }

    static object Credentials()
    {
        Console.WriteLine("Create the first local Monica account. No email will be sent.");
        for (;;) {
            string email = Prompt("Email: ", false).Trim();
            if (!ValidEmail(email)) {
                Console.WriteLine("Please enter an email address such as name@example.com.");
                continue;
            }
            string password = Prompt("Password (12-512 characters, hidden): ", true);
            if (password.Length < 12 || password.Length > 512 || password != Prompt("Confirm password: ", true)) {
                Console.WriteLine("Please check the password length and confirmation.");
                continue;
            }
            return new { email, password };
        }
    }

    static void Session(string testId, bool restart)
    {
        bool test = testId != "";
        var start = Child(System.Reflection.Assembly.GetExecutingAssembly().Location, "--host " + testId);
        start.RedirectStandardInput = start.RedirectStandardOutput = true;
        using (var host = Process.Start(start)) {
            try {
                string line;
                while ((line = host.StandardOutput.ReadLine()) != null && !line.StartsWith("READY "))
                    Console.WriteLine(line);
                if (line == null) throw new Exception("Could not start Monica.");
                string origin = "http://127.0.0.1:" + int.Parse(line.Split(' ')[1]);
                bool first = line.EndsWith(" new");
                if (cancelled) throw new OperationCanceledException();
                if (test) {
                    var pidFile = Path.Combine(data, @"db\postmaster.pid");
                    if (!File.Exists(pidFile)) throw new Exception("Missing database process file.");
                }
                if (test && first == restart) throw new Exception("Unexpected account state.");
                if (!Request(origin + "/login").Contains("<title>Monica Rust</title>"))
                    throw new Exception("Missing Web interface.");
                var fixture = new { email = "smoke@example.invalid", password = "isolated-test-password-82" };
                if (first) Request(origin + "/api/v1/auth/bootstrap", null, test ? fixture : Credentials());
                if (test) {
                    if (!Request(origin + "/api/v1/auth/login", null, fixture).Contains("\"authenticated\""))
                        throw new Exception("Login failed.");
                    Console.WriteLine(restart ? "Restart and login OK" : "First account and login OK");
                    return;
                }
                Console.WriteLine("Open " + origin + "/login in your browser. Press Enter here to quit.");
                try { Process.Start(new ProcessStartInfo(origin + "/login") { UseShellExecute = true }); }
                catch (Exception e) { Console.WriteLine(e.Message); }
                while (!cancelled && !host.WaitForExit(200))
                    if (Console.KeyAvailable && Console.ReadKey(true).Key == ConsoleKey.Enter) break;
            } finally {
                Console.WriteLine("Stopping Monica...");
                host.StandardInput.Close();
                string errors = host.StandardOutput.ReadToEnd();
                host.WaitForExit();
                if (host.ExitCode != 0) throw new Exception("Host failed. " + errors.Trim());
            }
        }
    }

    static int Main(string[] args)
    {
        bool host = args.Length > 0 && args[0] == "--host";
        bool test = args.Length == 1 && args[0] == "--smoke-test";
        try {
            string id = test ? Guid.NewGuid().ToString("N") : host && args.Length == 2 ? Guid.ParseExact(args[1], "N").ToString("N") : "";
            data = id == "" ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Monica Rust")
                            : Path.Combine(Path.GetTempPath(), "Monica Rust Test " + id);
            if (host) {
                Directory.SetCurrentDirectory(data);
                Host();
                return 0;
            }
            if (test && (ValidEmail("a@b..com") || ValidEmail("a@-b.example") ||
                         !ValidEmail("user+tag@example.invalid")))
                throw new Exception("Email validation failed.");
            if (!test && args.Length != 0) throw new Exception("Unknown argument.");
            if (!test) Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; cancelled = true; };
            Console.WriteLine("Starting Monica Rust. Data: " + data);
            Directory.CreateDirectory(data);
            try {
                Session(id, false);
                if (test) {
                    Session(id, true);
                    if (File.Exists(Path.Combine(data, @"db\postmaster.pid"))) throw new Exception("PostgreSQL did not stop.");
                }
            } finally {
                if (test && !File.Exists(Path.Combine(data, @"db\postmaster.pid"))) Directory.Delete(data, true);
            }
            return 0;
        } catch (OperationCanceledException) { return test ? 1 : 0; }
        catch (Exception e) {
            Console.WriteLine(e.Message);
            if (!host && !test) { Console.WriteLine("Press Enter to close."); Console.ReadLine(); }
            return 1;
        }
    }
}
