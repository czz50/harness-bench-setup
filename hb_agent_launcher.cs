using System;
using System.Diagnostics;
using System.IO;
using System.Text;

internal static class HarnessBenchAgentLauncher
{
    private static string Quote(string arg)
    {
        if (arg == null) arg = "";
        var sb = new StringBuilder();
        sb.Append('"');
        var backslashes = 0;
        foreach (var c in arg)
        {
            if (c == '\\')
            {
                backslashes++;
            }
            else if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0)
                {
                    sb.Append('\\', backslashes);
                    backslashes = 0;
                }
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    private static int Main(string[] args)
    {
        try
        {
            var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(local))
                local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "AppData", "Local");

            var node = Path.Combine(local, "Programs", "DeepSeek Harness", "resources", "runtime",
                "primary-runtime", "dependencies", "node", "bin", "node.exe");
            var setup = Environment.GetEnvironmentVariable("HB_AGENT_SETUP_DIR");
            if (string.IsNullOrEmpty(setup)) setup = @"D:\deepseek\work\harness-bench-setup";
            var script = Path.Combine(setup, "hb_agent.mjs");

            if (!File.Exists(node))
            {
                Console.Error.WriteLine("[monesy] cannot find Node runtime: " + node);
                return 1;
            }
            if (!File.Exists(script))
            {
                Console.Error.WriteLine("[monesy] cannot find adapter: " + script);
                return 1;
            }

            var commandLine = new StringBuilder();
            commandLine.Append(Quote(script));
            foreach (var arg in args)
            {
                commandLine.Append(' ');
                commandLine.Append(Quote(arg));
            }

            var psi = new ProcessStartInfo
            {
                FileName = node,
                Arguments = commandLine.ToString(),
                UseShellExecute = false,
                WorkingDirectory = Environment.CurrentDirectory
            };
            // Node 24 reads this at startup and applies HTTP_PROXY / HTTPS_PROXY
            // to the adapter's own fetch (the runner already exports the proxy).
            if (string.IsNullOrEmpty(psi.EnvironmentVariables["NODE_USE_ENV_PROXY"]))
                psi.EnvironmentVariables["NODE_USE_ENV_PROXY"] = "1";

            using (var process = Process.Start(psi))
            {
                if (process == null)
                {
                    Console.Error.WriteLine("[monesy] failed to start the Node adapter");
                    return 1;
                }
                process.WaitForExit();
                return process.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("[monesy] " + error.Message);
            return 1;
        }
    }
}
