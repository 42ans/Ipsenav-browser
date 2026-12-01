# Ipsenav desktop host: launch a process on a newly created (non-input) Win32 desktop.
#
# Why: Chrome must run *headed* (real window, real GPU, real screen/focus) but the window
# must never reach the operator's screen. A Win32 desktop that is not the input desktop is
# never composited and cannot be reached without SwitchDesktop, so the window is real and
# invisible at the same time.
#
# Protocol:
#   in : -ConfigJson <path>  (UTF-8 JSON: { exe, args: [], desktop, cwd })
#   out: one JSON line {"ok":true,"pid":N,"desktop":"...","hostPid":N,"job":bool}
#        or {"ok":false,"error":"..."} and exit code 1
#   stdin: "quit" or EOF -> terminate the job, close the desktop, exit.
#
# ASCII only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.
param(
  [Parameter(Mandatory = $true)][string]$ConfigJson
)

$ErrorActionPreference = 'Stop'

$CSharp = @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public class BsDesktopLauncher
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateDesktop(string lpszDesktop, string lpszDevice, IntPtr pDevmode, uint dwFlags, uint dwDesiredAccess, IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseDesktop(IntPtr hDesktop);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcess(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetInformationJobObject(IntPtr hJob, int jobObjectInformationClass, IntPtr lpJobObjectInformation, uint cbJobObjectInformationLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    public IntPtr DesktopHandle = IntPtr.Zero;
    public IntPtr JobHandle = IntPtr.Zero;
    public int ProcessId;
    public int LastError;
    public bool JobAssigned;

    // CreateProcessW/CommandLineToArgvW quoting: quote only when needed, escape
    // backslashes that precede a quote (the classic algorithm).
    public static string QuoteArg(string arg)
    {
        if (arg == null) return "\"\"";
        bool need = arg.Length == 0;
        for (int i = 0; i < arg.Length && !need; i++)
        {
            char c = arg[i];
            if (c == ' ' || c == '\t' || c == '"') need = true;
        }
        if (!need) return arg;

        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        for (int i = 0; i < arg.Length; i++)
        {
            char c = arg[i];
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
                continue;
            }
            if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
            sb.Append(c);
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    public bool Launch(string exe, string[] args, string desktop, string cwd)
    {
        // DESKTOP_ALL_ACCESS = 0x000F01FF
        DesktopHandle = CreateDesktop(desktop, null, IntPtr.Zero, 0, 0x000F01FF, IntPtr.Zero);
        if (DesktopHandle == IntPtr.Zero)
        {
            LastError = Marshal.GetLastWin32Error();
            return false;
        }

        JobHandle = CreateJobObject(IntPtr.Zero, null);
        if (JobHandle != IntPtr.Zero)
        {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            // JOB_OBJECT_LIMIT_BREAKAWAY_OK (0x0800): Chromium's sandboxed children must be
            // able to break away when the browser process is already in a job.
            // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000): reap the tree if this host dies.
            info.BasicLimitInformation.LimitFlags = 0x0800 | 0x2000;
            int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(len);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(JobHandle, 9, ptr, (uint)len);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        STARTUPINFO si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.lpDesktop = desktop;

        StringBuilder cmd = new StringBuilder();
        cmd.Append(QuoteArg(exe));
        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                cmd.Append(' ');
                cmd.Append(QuoteArg(args[i]));
            }
        }

        PROCESS_INFORMATION pi;
        bool ok = CreateProcess(null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, cwd, ref si, out pi);
        if (!ok)
        {
            LastError = Marshal.GetLastWin32Error();
            CloseDesktop(DesktopHandle);
            DesktopHandle = IntPtr.Zero;
            if (JobHandle != IntPtr.Zero) { CloseHandle(JobHandle); JobHandle = IntPtr.Zero; }
            return false;
        }

        ProcessId = pi.dwProcessId;
        if (JobHandle != IntPtr.Zero)
        {
            JobAssigned = AssignProcessToJobObject(JobHandle, pi.hProcess);
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return true;
    }

    public void Stop()
    {
        if (JobHandle != IntPtr.Zero)
        {
            TerminateJobObject(JobHandle, 1);
            CloseHandle(JobHandle);
            JobHandle = IntPtr.Zero;
        }
        if (DesktopHandle != IntPtr.Zero)
        {
            CloseDesktop(DesktopHandle);
            DesktopHandle = IntPtr.Zero;
        }
    }
}
'@

$launcher = $null

function Write-Payload([hashtable]$payload) {
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

try {
  Add-Type -TypeDefinition $CSharp -Language CSharp

  $raw = [System.IO.File]::ReadAllText($ConfigJson, [System.Text.Encoding]::UTF8)
  $config = $raw | ConvertFrom-Json
  $argsArray = @()
  if ($null -ne $config.args) { $argsArray = [string[]]$config.args }

  $launcher = New-Object BsDesktopLauncher
  $ok = $launcher.Launch($config.exe, $argsArray, $config.desktop, $config.cwd)
  if (-not $ok) {
    throw ("launch failed, Win32 error " + $launcher.LastError)
  }

  Write-Payload @{
    ok = $true
    pid = $launcher.ProcessId
    desktop = $config.desktop
    job = $launcher.JobAssigned
    hostPid = $PID
  }

  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq 'quit') { break }
  }
}
catch {
  Write-Payload @{ ok = $false; error = $_.Exception.Message }
  if ($null -ne $launcher) { $launcher.Stop() }
  exit 1
}
finally {
  if ($null -ne $launcher) { $launcher.Stop() }
}
