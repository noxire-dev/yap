// yap's icon by the clock. Compiled on this computer by src/tray.ts with the C# 5 compiler every Windows carries, so
// no newer syntax. yap.exe tray | quit | --selftest; YAP_HOME and YAP_PORT as for yap itself. Beside the exe,
// yap.txt says where yap is: the bun to run it with, its cli.ts, its icons, one a line.
using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

class Agent
{
    public string Id = "", Kind = "", Name = "", State = "", Doing = "";
    public double At;
    public List<KeyValuePair<string, string>> Asks = new List<KeyValuePair<string, string>>();
    public bool Waiting { get { return State == "waiting" || Asks.Count > 0; } }
    public bool Working { get { return State == "working"; } }
}

/// <summary>GET /api/app, the part the icon shows. A yap too old to have it reads as one with no agents.</summary>
class Snapshot
{
    public List<Agent> Agents = new List<Agent>();
    public string Notify = "all";
    public bool Awake = true;
    public int Pid;
    /// <summary>The apps this computer is connected to that have a page to open: name and address.</summary>
    public List<KeyValuePair<string, string>> Apps = new List<KeyValuePair<string, string>>();

    static string Str(IDictionary<string, object> o, string k) { object v; return o.TryGetValue(k, out v) && v is string ? (string)v : ""; }
    static double Num(IDictionary<string, object> o, string k)
    {
        object v;
        return o.TryGetValue(k, out v) && (v is int || v is long || v is decimal || v is double) ? Convert.ToDouble(v) : 0;
    }
    static IEnumerable<IDictionary<string, object>> List(IDictionary<string, object> o, string k)
    {
        object v;
        if (!o.TryGetValue(k, out v) || !(v is IEnumerable) || v is string) yield break;
        foreach (object x in (IEnumerable)v) if (x is IDictionary<string, object>) yield return (IDictionary<string, object>)x;
    }

    public static Snapshot Parse(string json)
    {
        var s = new Snapshot();
        var o = new JavaScriptSerializer { MaxJsonLength = 32 << 20 }.DeserializeObject(json) as IDictionary<string, object>;
        if (o == null) return s;
        s.Pid = (int)Num(o, "pid");
        object set;
        if (o.TryGetValue("settings", out set) && set is IDictionary<string, object>)
        {
            var d = (IDictionary<string, object>)set;
            if (Str(d, "notify") != "") s.Notify = Str(d, "notify");
            object a;
            if (d.TryGetValue("awake", out a) && a is bool) s.Awake = (bool)a;
        }
        foreach (var x in List(o, "relays"))
            if (Str(x, "page") != "") s.Apps.Add(new KeyValuePair<string, string>(Str(x, "name"), Str(x, "page")));
        foreach (var x in List(o, "agents"))
        {
            var a = new Agent { Id = Str(x, "id"), Kind = Str(x, "kind"), Name = Str(x, "name"), State = Str(x, "state"), Doing = Str(x, "doing"), At = Num(x, "at") };
            if (a.Name == "") a.Name = Str(x, "project") != "" ? Str(x, "project") : "An agent";
            foreach (var q in List(x, "asks")) a.Asks.Add(new KeyValuePair<string, string>(Str(q, "id"), Str(q, "text")));
            s.Agents.Add(a);
        }
        return s;
    }

    public int Working { get { return Agents.FindAll(a => a.Working).Count; } }
    /// <summary>The ones that end with yap. A session in somebody's own terminal goes on without it.</summary>
    public int Ending { get { return Agents.FindAll(a => a.Kind != "session" && (a.Working || a.Waiting)).Count; } }
    public int Waiting { get { return Agents.FindAll(a => a.Waiting).Count; } }
}

class Notice { public string Title, Text, Agent; }

/// <summary>What is worth telling the person, each thing once. Told nothing about what was already so when it began.</summary>
class Notices
{
    readonly Dictionary<string, string> state = new Dictionary<string, string>();
    readonly HashSet<string> asked = new HashSet<string>();
    double since = -1;

    public List<Notice> Read(Snapshot s, double now)
    {
        var all = new List<Notice>();
        bool first = since < 0;
        if (first) since = now;
        foreach (var a in s.Agents)
        {
            string was;
            bool known = state.TryGetValue(a.Id, out was);
            string is_ = a.Waiting ? "waiting" : a.State;
            state[a.Id] = is_;
            bool fresh = false;
            string text = "";
            foreach (var q in a.Asks) if (asked.Add(a.Id + "\n" + q.Key)) { fresh = true; text = q.Value; }
            if (first) continue;
            if (a.Waiting)
            {
                if (fresh || (a.Asks.Count == 0 && was != "waiting")) all.Add(new Notice { Title = a.Name + " asks you", Text = text != "" ? text : a.Doing != "" ? a.Doing : "It waits for your answer.", Agent = a.Id });
                continue;
            }
            if (s.Notify != "all") continue;
            // One that came and went between two reads counts too; one from before the icon started does not.
            bool ended = known ? was == "working" || (was == "waiting" && is_ != "idle") : a.At > since;
            if (!ended) continue;
            // One that is "stopped" is no news: the person did that.
            if (is_ == "failed") all.Add(new Notice { Title = a.Name + " failed", Text = a.Doing != "" ? a.Doing : "Open yap to see why.", Agent = a.Id });
            // A session in somebody's own terminal goes idle at the end of every turn, in front of them.
            else if (is_ == "done" || (is_ == "idle" && known && a.Kind != "session")) all.Add(new Notice { Title = a.Name + " finished", Text = a.Doing != "" ? a.Doing : "Open yap to see what it did.", Agent = a.Id });
        }
        if (s.Notify == "off") all.Clear();
        return all;
    }

    /// <summary>Windows shows one at a time, so several at once become one.</summary>
    public static Notice One(List<Notice> all)
    {
        if (all.Count < 2) return all.Count == 0 ? null : all[0];
        var lines = new List<string>();
        foreach (var n in all) if (lines.Count < 3) lines.Add(n.Title);
        if (all.Count > 3) lines.Add("and " + (all.Count - 3) + " more");
        return new Notice { Title = all.Count + " agents have news", Text = string.Join("\n", lines.ToArray()), Agent = "" };
    }
}

/// <summary>When to start yap again. A yap that dies soon after each start still runs out of tries.</summary>
class Tries
{
    public const int Max = 5;
    static readonly int[] Wait = { 0, 1000, 3000, 8000, 20000 };
    public int Used;
    public bool GaveUp { get { return Used >= Max; } }
    /// <summary>Milliseconds to wait before the next try; counts it.</summary>
    public int Next() { return Wait[Math.Min(Used++, Wait.Length - 1)]; }
    public void Up(double forMs) { if (forMs >= 60000) Used = 0; }
    public void Reset() { Used = 0; }
}

static class Say
{
    public static string Agents(int n) { return n == 1 ? "1 agent" : n + " agents"; }
    public static string Cut(string s, int n)
    {
        s = s.Replace("\r", "").Replace('\n', ' ').Replace('\t', ' ').Trim();
        if (s.Length <= n) return s;
        int end = n - 1;
        if (char.IsHighSurrogate(s[end - 1])) end--;
        return s.Substring(0, end).TrimEnd() + "\u2026";
    }
    public static string Head(Snapshot s)
    {
        int w = s.Working, q = s.Waiting;
        if (w == 0 && q == 0) return "No agent is working";
        string asks = Agents(q) + (q == 1 ? " needs you" : " need you");
        return q == 0 ? Agents(w) + " working" : w == 0 ? asks : asks + ", " + w + " working";
    }
    public static string Line(Agent a)
    {
        string what = a.Waiting ? "needs you" : a.Doing != "" ? a.Doing : "working";
        return Cut(Cut(a.Name, 32) + ": " + what, 60).Replace("&", "&&");
    }
    /// <summary>The ones to list: waiting on the person first, then working.</summary>
    public static List<Agent> Top(Snapshot s)
    {
        var l = s.Agents.FindAll(a => a.Waiting);
        l.AddRange(s.Agents.FindAll(a => a.Working && !a.Waiting));
        return l;
    }
    /// <summary>A command line argument, quoted the way Windows programs read it back.</summary>
    public static string Arg(string s)
    {
        var b = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in s)
        {
            if (c == '\\') { slashes++; continue; }
            b.Append('\\', c == '"' ? slashes * 2 + 1 : slashes).Append(c);
            slashes = 0;
        }
        return b.Append('\\', slashes * 2).Append('"').ToString();
    }
}

/// <summary>Something answers on yap's port and can't show that it is yap.</summary>
class NotYap : Exception { public NotYap() : base("what answers on " + Place.Url + " can't show that it is yap") { } }

static class Place
{
    public static readonly string Home = Path.GetFullPath(Env("YAP_HOME") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".yap"));
    public static readonly string Url = "http://127.0.0.1:" + (Env("YAP_PORT") ?? "4170");
    public static string Log { get { return Path.Combine(Home, "daemon.log"); } }
    static string Env(string k) { string v = Environment.GetEnvironmentVariable(k); return string.IsNullOrEmpty(v) ? null : v; }

    /// <summary>One icon per home: the name its lock and its quit signal share.</summary>
    public static string Key()
    {
        ulong h = 14695981039346656037;
        foreach (char c in Home.TrimEnd('\\', '/').ToLowerInvariant()) h = unchecked((h ^ c) * 1099511628211);
        return "Local\\yap-" + h.ToString("x16");
    }
    /// <summary>bun, cli.ts, icons.</summary>
    public static string[] Parts() { return File.ReadAllLines(Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "yap.txt")); }
    public static string Token() { try { return File.ReadAllText(Path.Combine(Home, "token")).Trim(); } catch (Exception) { return ""; } }

    public static void Note(string line)
    {
        try
        {
            Directory.CreateDirectory(Home);
            using (var f = new FileStream(Log, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
            {
                byte[] b = Encoding.UTF8.GetBytes(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " icon: " + line + "\n");
                f.Write(b, 0, b.Length);
            }
        }
        catch (Exception) { }
    }

    /// <summary>What bun is given, as FLAGS in src/start.ts: it takes no .env and no bunfig.toml from the folder it runs in.</summary>
    public static string Command(string cli, params string[] args)
    {
        var line = new StringBuilder("--no-env-file " + Say.Arg("--config=" + Path.Combine(Path.GetDirectoryName(cli), "empty.toml")) + " " + Say.Arg(cli));
        foreach (string a in args) line.Append(' ').Append(Say.Arg(a));
        return line.ToString();
    }

    /// <summary>Runs yap's own command line with no window. Null when it went well, else what it said.</summary>
    public static string Yap(int wait, params string[] args)
    {
        try
        {
            string[] parts = Parts();
            string bun = File.Exists(parts[0]) ? parts[0] : "bun.exe";
            var info = new ProcessStartInfo(bun, Command(parts[1], args)) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, WorkingDirectory = Home };
            Directory.CreateDirectory(Home);
            using (var p = new Process { StartInfo = info })
            {
                var err = new StringBuilder();
                p.ErrorDataReceived += (o, e) => { if (e.Data != null) lock (err) if (err.Length < 2000) err.Append(e.Data).Append(' '); };
                p.Start();
                p.BeginErrorReadLine();
                // Only for the process: what it starts can hold its error pipe open for as long as yap lives.
                if (!p.WaitForExit(wait)) return "it took too long";
                if (p.ExitCode == 0) return null;
                Thread.Sleep(100);
                lock (err) return err.Length > 0 ? err.ToString().Trim() : "it ended with " + p.ExitCode;
            }
        }
        catch (Exception e) { return e.Message; }
    }

    /// <summary>Whether anything listens on yap's port. Asked of Windows, which takes two seconds to refuse a connection to a closed one.</summary>
    public static bool Taken()
    {
        int port = new Uri(Url).Port;
        foreach (var e in System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()) if (e.Port == port) return true;
        return false;
    }

    static HttpWebRequest Plain(string path, string method, int timeout)
    {
        var r = (HttpWebRequest)WebRequest.Create(Url + path);
        r.Proxy = null;
        r.AllowAutoRedirect = false;
        r.Method = method;
        r.Timeout = timeout;
        r.ReadWriteTimeout = timeout;
        return r;
    }
    static string Hex(byte[] b) { return BitConverter.ToString(b).Replace("-", "").ToLowerInvariant(); }
    public static string Proof(string token, int port, string nonce)
    {
        using (var h = new HMACSHA256(Encoding.UTF8.GetBytes(token))) return Hex(h.ComputeHash(Encoding.UTF8.GetBytes("yap " + port + " " + nonce)));
    }
    /// <summary>With yap down any program can answer on its port, and the token is good again once yap is back: who answers shows first that it has it too.</summary>
    static void Prove(string token, int timeout)
    {
        var b = new byte[32];
        using (var random = new RNGCryptoServiceProvider()) random.GetBytes(b);
        string nonce = Hex(b), said = "";
        try
        {
            using (var res = Plain("/api/proof/" + nonce, "GET", timeout).GetResponse())
            using (var s = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) { var c = new char[200]; said = new string(c, 0, s.ReadBlock(c, 0, c.Length)); }
        }
        catch (WebException e) { if (e.Response == null) throw; e.Response.Close(); }
        if (said != "{\"proof\":\"" + Proof(token, new Uri(Url).Port, nonce) + "\"}") throw new NotYap();
    }

    /// <summary>A request to yap, with the token once it has shown that it is yap. Throws when it has not.</summary>
    public static HttpWebRequest Ask(string path, string method, int timeout)
    {
        string token = Token();
        if (token != "") Prove(token, timeout);
        var r = Plain(path, method, timeout);
        r.Headers["x-yap-token"] = token;
        if (method != "GET") { r.ContentType = "application/json"; r.ContentLength = 0; }
        return r;
    }
    public static string Read(string path, string method, int timeout)
    {
        using (var res = Ask(path, method, timeout).GetResponse())
        using (var s = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return s.ReadToEnd();
    }
}

enum Line { Starting, Up, Lost, Refused, GaveUp }

/// <summary>Holds the line to yap on a thread of its own: starts it, follows it, brings it back.</summary>
class Keeper
{
    // yap pings every 30 seconds when nothing changes; past this the line is dead and not only quiet.
    const int Quiet = 75000;
    readonly Action<Line, Snapshot> tell;
    readonly AutoResetEvent nudge = new AutoResetEvent(false);
    readonly AutoResetEvent pinged = new AutoResetEvent(false);
    readonly Tries tries = new Tries();
    readonly object gate = new object();
    volatile bool over, fresh;
    volatile HttpWebRequest open;
    Thread line;
    bool live;

    public Keeper(Action<Line, Snapshot> tell) { this.tell = tell; }
    public void Start()
    {
        line = new Thread(Run, 256 * 1024) { IsBackground = true, Name = "line" };
        line.Start();
        new Thread(Follow, 256 * 1024) { IsBackground = true, Name = "read" }.Start();
    }
    /// <summary>Returns once no start is under way, or yap could come up after it was told to stop.</summary>
    public void End() { over = true; Drop(); line.Join(31000); }
    /// <summary>The computer woke, or the person asked: look again now, with every try back.</summary>
    public void Again() { fresh = true; Drop(); }
    void Drop() { var r = open; if (r != null) try { r.Abort(); } catch (Exception) { } nudge.Set(); }

    void Tell(Line l, Snapshot s) { lock (gate) { live = l == Line.Up; if (!over) tell(l, s); } }

    void Run()
    {
        while (!over)
        {
            if (fresh) { fresh = false; tries.Reset(); }
            int status;
            var up = Stopwatch.StartNew();
            bool was = Stream(out status);
            if (over) return;
            if (was)
            {
                tries.Up(up.ElapsedMilliseconds);
                Tell(Line.Lost, null);
                // yap replacing itself with newer code is back in a moment; look before starting one.
                nudge.WaitOne(1000);
                continue;
            }
            if (status == 403) { Tell(Line.Refused, null); nudge.WaitOne(5000); continue; }
            if (tries.GaveUp)
            {
                Tell(Line.GaveUp, null);
                // Somebody may still start it by hand: keep an eye out, start nothing.
                nudge.WaitOne(30000);
                continue;
            }
            Tell(Line.Starting, null);
            int wait = tries.Next();
            if (wait > 0) nudge.WaitOne(wait);
            if (over) return;
            if (fresh) continue;
            string wrong = status > 0 ? "what answers on " + Place.Url + " can't show that it is yap: another program, or a yap from before this version, which a restart of the computer ends" : Place.Yap(30000, "start", "--tray");
            if (wrong == null) continue;
            Place.Note("could not start yap (try " + tries.Used + " of " + Tries.Max + "): " + wrong);
            if (tries.GaveUp) Place.Note("gave up. Choose 'Try again' on the icon by the clock, or run: yap start");
        }
    }

    /// <summary>Reads the stream until it breaks. False when it never opened; status is the answer, 0 for none.</summary>
    bool Stream(out int status)
    {
        status = 0;
        bool was = false;
        if (!Place.Taken()) return false;
        try
        {
            var r = Place.Ask("/api/stream", "GET", 5000);
            r.ReadWriteTimeout = Quiet;
            r.KeepAlive = false;
            open = r;
            if (over) return false;
            using (var res = (HttpWebResponse)r.GetResponse())
            {
                if (!res.ContentType.StartsWith("text/event-stream")) { status = (int)res.StatusCode; r.Abort(); return false; }
                was = true;
                lock (gate) live = true;
                var b = new byte[512];
                var s = res.GetResponseStream();
                while (!over && s.Read(b, 0, b.Length) > 0) pinged.Set();
            }
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res != null) { status = (int)res.StatusCode; res.Close(); }
        }
        catch (NotYap) { status = 1; }
        catch (Exception) { }
        finally { open = null; }
        return was;
    }

    /// <summary>One read of the agents for each ping, a second apart at the least.</summary>
    void Follow()
    {
        while (!over)
        {
            pinged.WaitOne();
            Snapshot s = null;
            try { s = Snapshot.Parse(Place.Read("/api/app", "GET", 10000)); }
            catch (WebException e)
            {
                var res = e.Response as HttpWebResponse;
                if (res != null && res.StatusCode == HttpStatusCode.NotFound) s = new Snapshot();
                if (res != null) res.Close();
            }
            catch (Exception) { }
            // The line can drop while this was out: what it brought is old then.
            lock (gate) if (s != null && live) Tell(Line.Up, s);
            Thread.Sleep(1000);
        }
    }
}

static class Native
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct NotifyData
    {
        public int cbSize; public IntPtr hWnd; public int uID, uFlags, uCallbackMessage; public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
        public int dwState, dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
        public int uTimeout;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
        public int dwInfoFlags; public Guid guidItem; public IntPtr hBalloonIcon;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 1)]
    public struct DialogConfig
    {
        public int cbSize; public IntPtr hwndParent, hInstance; public int dwFlags, dwCommonButtons;
        public string pszWindowTitle; public IntPtr hMainIcon; public string pszMainInstruction, pszContent;
        public int cButtons; public IntPtr pButtons; public int nDefaultButton, cRadioButtons; public IntPtr pRadioButtons; public int nDefaultRadioButton;
        public string pszVerificationText, pszExpandedInformation, pszExpandedControlText, pszCollapsedControlText;
        public IntPtr hFooterIcon; public string pszFooter; public IntPtr pfCallback, lpCallbackData; public int cxWidth;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 1)]
    public struct DialogButton { public int id; public string text; }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern bool Shell_NotifyIcon(int message, ref NotifyData data);
    [DllImport("comctl32.dll", CharSet = CharSet.Unicode)] public static extern int TaskDialogIndirect(ref DialogConfig config, out int button, out int radio, out bool check);
    [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int RegisterWindowMessage(string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string name);
    [DllImport("user32.dll")] public static extern int GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetSystemMetricsForDpi(int index, int dpi);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    // Undocumented and unnamed, the same in every Windows since 1809: what Explorer and the browsers use for dark menus.
    [DllImport("uxtheme.dll", EntryPoint = "#135")] public static extern int SetPreferredAppMode(int mode);
    [DllImport("uxtheme.dll", EntryPoint = "#136")] public static extern void FlushMenuThemes();

    public static void MenuTheme()
    {
        if (Environment.OSVersion.Version.Build < 17763) return;
        try { SetPreferredAppMode(1); FlushMenuThemes(); } catch (Exception) { }
    }
    /// <summary>The size the taskbar draws an icon at, which follows the taskbar's own screen.</summary>
    public static int IconSize()
    {
        try
        {
            int dpi = GetDpiForWindow(FindWindow("Shell_TrayWnd", null));
            if (dpi > 0) return GetSystemMetricsForDpi(49, dpi);
        }
        catch (EntryPointNotFoundException) { }
        return SystemInformation.SmallIconSize.Width;
    }

    /// <summary>A question with its own words on the buttons, and no sound. True only for the first button.</summary>
    public static bool Confirm(IntPtr owner, IntPtr icon, string head, string text, string yes, string no)
    {
        int size = Marshal.SizeOf(typeof(DialogButton));
        IntPtr buttons = Marshal.AllocHGlobal(size * 2);
        Marshal.StructureToPtr(new DialogButton { id = 100, text = yes }, buttons, false);
        Marshal.StructureToPtr(new DialogButton { id = 101, text = no }, IntPtr.Add(buttons, size), false);
        // 0x0002 the icon is a handle, 0x0008 Escape closes it.
        var c = new DialogConfig { cbSize = Marshal.SizeOf(typeof(DialogConfig)), hwndParent = owner, dwFlags = 0x000A, pszWindowTitle = "yap", hMainIcon = icon, pszMainInstruction = head, pszContent = text, cButtons = 2, pButtons = buttons, nDefaultButton = 101 };
        int hit = 0, radio; bool check;
        try { return TaskDialogIndirect(ref c, out hit, out radio, out check) == 0 && hit == 100; }
        finally { for (int i = 0; i < 2; i++) Marshal.DestroyStructure(IntPtr.Add(buttons, size * i), typeof(DialogButton)); Marshal.FreeHGlobal(buttons); }
    }
}

class Tray : NativeWindow
{
    const uint Continuous = 0x80000000, SystemRequired = 1;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ContextMenu menu = new ContextMenu();
    readonly SynchronizationContext ui = SynchronizationContext.Current;
    readonly Notices notices = new Notices();
    readonly int taskbar = Native.RegisterWindowMessage("TaskbarCreated");
    readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
    readonly Keeper keeper;
    Line line = Line.Starting;
    Snapshot now = new Snapshot();
    string shown = "", target = "";
    bool awake, asking;
    volatile bool quitting;
    int clicked;

    public Tray()
    {
        // A window nobody sees: what Windows tells every window (the taskbar is back, the computer woke) comes here.
        CreateHandle(new CreateParams { Caption = "yap", Style = unchecked((int)0x80000000), ExStyle = 0x80 });
        Native.MenuTheme();
        menu.Popup += (o, e) => { Native.MenuTheme(); Fill(); };
        Fill();
        icon.ContextMenu = menu;
        icon.MouseClick += (o, e) => { if (e.Button == MouseButtons.Left) Open(""); };
        icon.BalloonTipClicked += (o, e) => Open(target);
        Show();
        icon.Visible = true;
        keeper = new Keeper((l, s) => ui.Post(x => Heard(l, s), null));
        keeper.Start();
    }

    void Heard(Line l, Snapshot s)
    {
        if (quitting) return;
        if (l == Line.GaveUp && line != Line.GaveUp) Balloon("yap will not start", "It was tried " + Tries.Max + " times. Click to see what went wrong.", "log");
        line = l;
        now = s ?? new Snapshot();
        if (s != null)
        {
            var n = Notices.One(notices.Read(s, (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds));
            if (n != null) Balloon(n.Title, n.Text, n.Agent);
        }
        Awake(s != null && s.Awake && s.Working > 0);
        Show();
    }

    /// <summary>Windows ties this to the thread that asked, so only the window's thread ever calls it.</summary>
    void Awake(bool on)
    {
        if (on == awake) return;
        awake = on;
        Native.SetThreadExecutionState(on ? Continuous | SystemRequired : Continuous);
        if (Environment.GetEnvironmentVariable("YAP_TRAY_TRACE") == "1") Place.Note(on ? "keeps the computer awake" : "lets the computer sleep");
    }

    string Title()
    {
        switch (line)
        {
            case Line.Up: return Say.Head(now);
            case Line.Refused: return "yap does not accept this icon";
            case Line.GaveUp: return "yap will not start";
            case Line.Lost: return "yap stopped, bringing it back";
            default: return "yap is starting";
        }
    }

    void Show()
    {
        string name = line != Line.Up ? "off" : now.Waiting > 0 ? "asks" : now.Working > 0 ? "working" : "idle";
        int size = Native.IconSize();
        if (shown != name + size) { shown = name + size; icon.Icon = Load(name, size); }
        string tip = Say.Cut(Title().StartsWith("yap") ? Title() : "yap: " + Title(), 63);
        if (icon.Text != tip) icon.Text = tip;
    }

    Icon Load(string name, int size)
    {
        Icon i;
        if (icons.TryGetValue(name + size, out i)) return i;
        try { i = new Icon(Path.Combine(Place.Parts()[2], "tray-" + name + ".ico"), size, size); }
        catch (Exception) { i = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        return icons[name + size] = i;
    }

    void Add(string text, Action go)
    {
        var i = new MenuItem(text);
        i.Click += (o, e) => go();
        menu.MenuItems.Add(i);
    }

    void Fill()
    {
        foreach (MenuItem old in new ArrayList(menu.MenuItems)) old.Dispose();
        menu.MenuItems.Clear();
        // Not greyed out: it is the first thing to read here.
        Add(Title(), () => Open(line == Line.GaveUp || line == Line.Refused ? "log" : ""));
        var top = Say.Top(now);
        for (int i = 0; i < top.Count && i < 3; i++) { string id = top[i].Id; Add(Say.Line(top[i]), () => Open(id)); }
        if (top.Count > 3) Add("and " + (top.Count - 3) + " more", () => Open(""));
        if (line == Line.GaveUp || line == Line.Refused)
        {
            Add("See what went wrong", Log);
            Add("Try again", () => { line = Line.Starting; Show(); keeper.Again(); });
        }
        menu.MenuItems.Add("-");
        Add("Open yap", () => Open(""));
        menu.MenuItems[menu.MenuItems.Count - 1].DefaultItem = true;
        foreach (var a in now.Apps) { string page = a.Value; if (page.StartsWith("https://") || page.StartsWith("http://")) Add("Open " + a.Key.Replace("&", "&&"), () => Start(page)); }
        Add("Settings", () => Open("settings"));
        menu.MenuItems.Add("-");
        Add(now.Ending > 0 ? "Quit yap (" + Say.Agents(now.Ending) + " working)" : "Quit yap", Quit);
    }

    static void Start(string what) { try { Process.Start(new ProcessStartInfo(what) { UseShellExecute = true }).Dispose(); } catch (Exception) { } }
    void Log() { if (!File.Exists(Place.Log)) Place.Note("nothing written yet"); Start(Place.Log); }

    void Open(string agent)
    {
        if (agent == "log") { Log(); return; }
        // A double click is one wish.
        int t = Environment.TickCount;
        if (clicked != 0 && unchecked(t - clicked) < 1200) return;
        clicked = t;
        ThreadPool.QueueUserWorkItem(x =>
        {
            string wrong = agent == "" ? Place.Yap(30000, "app") : Place.Yap(30000, "app", agent);
            if (wrong == null) return;
            Place.Note("could not open the window: " + wrong);
            ui.Post(y => Balloon("yap could not open its window", Say.Cut(wrong, 200), "log"), null);
        });
    }

    /// <summary>NotifyIcon's own ShowBalloonTip plays a sound and can't be told not to, so this speaks to the same icon itself.</summary>
    void Balloon(string title, string text, string go)
    {
        target = go;
        try
        {
            const BindingFlags inside = BindingFlags.Instance | BindingFlags.NonPublic;
            var window = (NativeWindow)typeof(NotifyIcon).GetField("window", inside).GetValue(icon);
            int id = (int)typeof(NotifyIcon).GetField("id", inside).GetValue(icon);
            // 0x10: a notification. 0x4 our icon, 0x20 the large one, 0x10 no sound, 0x80 not in quiet hours.
            var d = new Native.NotifyData { cbSize = Marshal.SizeOf(typeof(Native.NotifyData)), hWnd = window.Handle, uID = id, uFlags = 0x10, szInfoTitle = Say.Cut(title, 63), szInfo = text.Length > 255 ? Say.Cut(text, 255) : text, dwInfoFlags = 0xB4, hBalloonIcon = Load("idle", 32).Handle };
            Native.Shell_NotifyIcon(1, ref d);
            if (Environment.GetEnvironmentVariable("YAP_TRAY_TRACE") == "1") Place.Note("notified: " + title + " | " + text.Replace("\n", " / "));
        }
        catch (Exception e) { Place.Note("could not notify: " + e.Message); }
    }

    void Quit()
    {
        if (asking || quitting) return;
        int ending = now.Ending;
        if (ending > 0)
        {
            asking = true;
            Native.SetForegroundWindow(Handle);
            bool yes = Native.Confirm(IntPtr.Zero, Load("working", 32).Handle, "Quit yap while " + Say.Agents(ending) + (ending == 1 ? " is" : " are") + " working?", "The work stops where it is. What is already changed in your files stays.", "Quit yap", "Keep working");
            asking = false;
            if (!yes) return;
        }
        quitting = true;
        int pid = now.Pid;
        icon.Text = "yap is quitting";
        ThreadPool.QueueUserWorkItem(x =>
        {
            keeper.End();
            bool gone = Stop(pid);
            if (!gone) Place.Note("yap was asked to quit and still answers on " + Place.Url);
            ui.Post(y => Leave(), null);
        });
    }

    /// <summary>Asks yap to stop and waits for it; one that hangs is ended by the process id it gave.</summary>
    static bool Stop(int pid)
    {
        try { Place.Read("/api/stop", "POST", 3000); } catch (Exception) { }
        for (int i = 0; i < 25; i++) { if (!Place.Taken()) return true; Thread.Sleep(200); }
        if (pid > 0) try { using (var p = Process.GetProcessById(pid)) if (p.ProcessName.StartsWith("bun")) { p.Kill(); p.WaitForExit(3000); } } catch (Exception) { }
        return !Place.Taken();
    }

    void Leave()
    {
        quitting = true;
        Awake(false);
        icon.Visible = false;
        icon.Dispose();
        Application.ExitThread();
    }
    /// <summary>The icon alone, yap left as it is: `yap quit` and a newer icon taking over.</summary>
    public void LeaveSoon() { quitting = true; keeper.End(); ui.Post(x => Leave(), null); }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == taskbar || m.Msg == 0x007E) { shown = ""; Show(); } // the taskbar is new, or the screen's size or scale is
        else if (m.Msg == 0x0218 && ((int)m.WParam == 0x12 || (int)m.WParam == 7)) keeper.Again(); // woke
        else if (m.Msg == 0x0016 && m.WParam != IntPtr.Zero) Leave(); // signing out
        base.WndProc(ref m);
    }
}

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        string cmd = args.Length > 0 ? args[0] : "tray";
        if (cmd == "--selftest") return Selftest.Run();
        if (cmd == "quit") return Quit();
        if (cmd != "tray") return 2;
        bool mine;
        using (var one = new Mutex(true, Place.Key(), out mine))
        {
            if (!mine) return 0;
            using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, Place.Key() + "-quit"))
            using (Running())
            {
                quit.Reset();
                SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
                Application.EnableVisualStyles();
                Application.ThreadException += (o, e) => Place.Note(e.Exception.ToString());
                AppDomain.CurrentDomain.UnhandledException += (o, e) => Place.Note(e.ExceptionObject.ToString());
                var tray = new Tray();
                ThreadPool.RegisterWaitForSingleObject(quit, (o, t) => tray.LeaveSoon(), null, -1, true);
                Application.Run();
                GC.KeepAlive(tray);
            }
            one.ReleaseMutex();
        }
        return 0;
    }

    /// <summary>tray.pid, there exactly while the icon is: Windows takes it away however this ends.</summary>
    static IDisposable Running()
    {
        try
        {
            Directory.CreateDirectory(Place.Home);
            var f = new FileStream(Path.Combine(Place.Home, "tray.pid"), FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete, 64, FileOptions.DeleteOnClose);
            byte[] b = Encoding.ASCII.GetBytes(Process.GetCurrentProcess().Id.ToString());
            f.Write(b, 0, b.Length);
            f.Flush();
            return f;
        }
        catch (Exception e) { Place.Note("no tray.pid: " + e.Message); return new MemoryStream(); }
    }

    /// <summary>0 when the icon is gone, 1 when it would not go.</summary>
    static int Quit()
    {
        EventWaitHandle quit;
        if (!EventWaitHandle.TryOpenExisting(Place.Key() + "-quit", out quit)) return 0;
        using (quit) quit.Set();
        using (var one = new Mutex(false, Place.Key()))
        {
            try { if (!one.WaitOne(35000)) return 1; } catch (AbandonedMutexException) { }
            one.ReleaseMutex();
        }
        return 0;
    }
}

static class Selftest
{
    static int failed;
    static readonly StringBuilder said = new StringBuilder();
    static void Is(object got, object want, string what)
    {
        if (Equals(got, want)) return;
        failed++;
        said.AppendLine("not ok: " + what + ": got " + got + ", want " + want);
    }
    static Snapshot Of(string agents, string notify) { return Snapshot.Parse("{\"pid\":7,\"settings\":{\"notify\":\"" + notify + "\",\"awake\":false},\"agents\":[" + agents + "]}"); }
    static string A(string id, string kind, string state, string asks, int at) { return "{\"id\":\"" + id + "\",\"kind\":\"" + kind + "\",\"name\":\"" + id + "\",\"state\":\"" + state + "\",\"doing\":null,\"at\":" + at + ",\"asks\":[" + asks + "]}"; }
    static string Q(string id) { return "{\"id\":\"" + id + "\",\"text\":\"Which one?\"}"; }
    static string Read(Notices n, string agents, string notify)
    {
        var t = new List<string>();
        foreach (var x in n.Read(Of(agents, notify), 100)) t.Add(x.Title);
        return string.Join(";", t.ToArray());
    }

    public static int Run()
    {
        var s = Of(A("a", "chat", "working", "", 1) + "," + A("b", "spawn", "waiting", Q("q"), 1), "asks");
        Is(s.Pid, 7, "pid"); Is(s.Notify, "asks", "notify"); Is(s.Awake, false, "awake");
        Is(s.Working, 1, "working"); Is(s.Waiting, 1, "waiting"); Is(Say.Head(s), "1 agent needs you, 1 working", "head");
        Is(Say.Top(s)[0].Id, "b", "the one that asks is first");
        Is(Of(A("a", "chat", "working", "", 1) + "," + A("b", "spawn", "waiting", Q("q"), 1) + "," + A("c", "session", "working", "", 1) + "," + A("d", "session", "waiting", Q("q"), 1) + "," + A("e", "chat", "stopped", "", 1), "all").Ending, 2, "Quit ends no session in a terminal");
        var apps = Snapshot.Parse("{\"relays\":[{\"name\":\"Rinai\",\"page\":\"https://rinai.dev/agents\"},{\"name\":\"no.page\",\"page\":null}]}").Apps;
        Is(apps.Count, 1, "only an app with a page can be opened"); Is(apps[0].Key + " " + apps[0].Value, "Rinai https://rinai.dev/agents", "the app's page");
        Is(Snapshot.Parse("{}").Agents.Count, 0, "an answer without agents"); Is(Snapshot.Parse("[]").Awake, true, "an answer of another shape");
        Is(Say.Head(new Snapshot()), "No agent is working", "nothing on");

        Is(Place.Command("C:\\a b\\cli.ts", "start", "--tray"), "--no-env-file \"--config=C:\\a b\\empty.toml\" \"C:\\a b\\cli.ts\" \"start\" \"--tray\"", "bun takes nothing from the folder");

        var n = new Notices();
        Is(Read(n, A("a", "chat", "waiting", Q("q0"), 1) + "," + A("b", "spawn", "failed", "", 1), "all"), "", "what was so before is not news");
        Is(Read(n, A("a", "chat", "waiting", Q("q0"), 1), "all"), "", "the same question again");
        Is(Read(n, A("a", "chat", "waiting", Q("q0") + "," + Q("q1"), 1), "all"), "a asks you", "a second question");
        Is(Read(n, A("a", "chat", "working", "", 1), "all"), "", "answered");
        Is(Read(n, A("a", "chat", "idle", "", 1), "all"), "a finished", "a turn ends");
        Is(Read(n, A("a", "chat", "idle", "", 1), "all"), "", "and is told once");
        Is(Read(n, A("a", "chat", "waiting", Q("q1"), 1), "all"), "", "a question that comes back");
        Is(Read(n, A("c", "session", "working", "", 1), "all"), "", "a session starts");
        Is(Read(n, A("c", "session", "idle", "", 1), "all"), "", "a session in a terminal goes idle");
        Is(Read(n, A("d", "spawn", "failed", "", 200), "all"), "d failed", "one that came and failed between two reads");
        Is(Read(n, A("e", "spawn", "done", "", 50), "all"), "", "one that ended before the icon started");
        Is(Read(n, A("g", "chat", "working", "", 200), "all") + Read(n, A("g", "chat", "stopped", "", 200), "all") + Read(n, A("h", "spawn", "stopped", "", 200), "all"), "", "one the person stopped");
        Is(Read(n, A("f", "spawn", "working", "", 200), "asks"), "", "asks only: starts");
        Is(Read(n, A("f", "spawn", "failed", "", 200), "asks"), "", "asks only: a failure is not told");
        Is(Read(n, A("f", "spawn", "waiting", Q("q2"), 200), "asks"), "f asks you", "asks only: a question is");
        Is(Read(n, A("f", "spawn", "waiting", Q("q3"), 200), "off"), "", "off");
        Is(Read(n, A("f", "spawn", "waiting", Q("q3"), 200), "all"), "", "what came while off is not told later");
        Is(Notices.One(new List<Notice>()), null, "nothing");
        Is(Notices.One(new List<Notice> { new Notice { Title = "a" }, new Notice { Title = "b" } }).Text, "a\nb", "two at once are one");

        var t = new Tries();
        int total = 0;
        for (int i = 0; i < Tries.Max; i++) { Is(t.GaveUp, false, "try " + i); total += t.Next(); t.Up(2000); }
        Is(t.GaveUp, true, "five tries, though each came up for a moment"); Is(total, 32000, "the waits");
        t.Up(60000); Is(t.GaveUp, false, "a minute up gives the tries back");

        Is(Say.Cut("one\ntwo", 20), "one two", "one line"); Is(Say.Cut("abcdef", 4), "abc\u2026", "cut");
        Is(Say.Cut("ab\ud83d\ude00cd", 4), "ab\u2026", "never half a letter");
        Is(Say.Line(new Agent { Name = "R&D", State = "working" }), "R&&D: working", "& is not a shortcut");
        Is(Say.Arg("a b\\"), "\"a b\\\\\"", "a trailing slash"); Is(Say.Arg("a\"b"), "\"a\\\"b\"", "a quote");
        Is(Place.Key().StartsWith("Local\\yap-"), true, "the lock's name");
        // The same as proof() in src/window.ts, whose check has this one too.
        Is(Place.Proof("a token", 4170, "00ff"), "e5c1e96cc94327a57c0bfae1dc230f0c1638f9374e8885e7def462cdac318589", "what yap answers to show it is yap");
        // Lets go of exactly what it took: Windows answers with the state before.
        Native.SetThreadExecutionState(0x80000001);
        Is(Native.SetThreadExecutionState(0x80000000) & 1, 1u, "keeps the computer awake"); Is(Native.SetThreadExecutionState(0x80000000) & 1, 0u, "and lets go");

        said.AppendLine(failed == 0 ? "icon ok" : failed + " failed");
        using (var o = Console.OpenStandardOutput()) { byte[] b = Encoding.UTF8.GetBytes(said.ToString()); o.Write(b, 0, b.Length); }
        return failed == 0 ? 0 : 1;
    }
}
