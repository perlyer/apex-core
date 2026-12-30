#requires -Version 5.1
<#
.SYNOPSIS
  Reproducible user-mode A/B hardware benchmark for ApexCore on Windows 10/11.
.DESCRIPTION
  Runs 3 trials and reports median metrics across 3 real kernel-scheduler scenarios:
    1. Frame Pacing under 16-Thread Contention (All Cores/15.625ms vs Golden Core + Offload + 0.5ms)
    2. Pure Physical Core vs SMT Sibling Contention (Shared HT/SMT pair vs Dedicated Physical Core)
    3. NTAPI System Timer Quantum & Sleep(1) Wakeup Precision (NtQueryTimerResolution + Sleep(1) loop)
  Always restores default timer resolution in a finally block and prints summary + JSON.
#>

param(
    [int]$Trials = 3,
    [string]$JsonOut = ""
)

$ErrorActionPreference = "Stop"

$benchSource = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class ApexCoreBenchmarkRunner {
    [DllImport("ntdll.dll")]
    private static extern int NtQueryTimerResolution(out uint minimumResolution, out uint maximumResolution, out uint currentResolution);

    [DllImport("ntdll.dll")]
    private static extern int NtSetTimerResolution(uint desiredResolution, bool setResolution, out uint currentResolution);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentThread();

    [DllImport("kernel32.dll")]
    private static extern UIntPtr SetThreadAffinityMask(IntPtr hThread, UIntPtr dwThreadAffinityMask);

    public struct TimerSnapshot {
        public double MinMs;
        public double MaxMs;
        public double CurrentMs;
    }

    public struct FramePacingMetrics {
        public int Frames;
        public double AvgFps;
        public double OnePctLowFps;
        public double PointOnePctLowFps;
        public double AvgFrameMs;
        public double MaxSpikeMs;
        public double JitterStdDevMs;
    }

    public struct ThroughputMetrics {
        public double ElapsedMs;
        public double FramesPerSec;
    }

    public struct WakeupMetrics {
        public double QueryTimerMs;
        public double AvgWakeupMs;
        public double P99WakeupMs;
        public double StdDevMs;
    }

    public static TimerSnapshot QueryTimer() {
        uint minRes, maxRes, curRes;
        NtQueryTimerResolution(out minRes, out maxRes, out curRes);
        TimerSnapshot s;
        s.MinMs = minRes / 10000.0;
        s.MaxMs = maxRes / 10000.0;
        s.CurrentMs = curRes / 10000.0;
        return s;
    }

    public static void SetHalfMsTimer(bool enable) {
        uint curRes;
        NtSetTimerResolution(5000u, enable, out curRes);
    }

    private static double BurnWork(int iterations) {
        double acc = 1.000123;
        for (int i = 0; i < iterations; i++) {
            acc = (acc * 1.0000017 + 0.000013) % 10000.0;
        }
        return acc;
    }

    private static double ComputeStdDev(double[] values, out double mean) {
        double sum = 0;
        for (int i = 0; i < values.Length; i++) sum += values[i];
        mean = sum / values.Length;

        double sqDiff = 0;
        for (int i = 0; i < values.Length; i++) {
            double diff = values[i] - mean;
            sqDiff += diff * diff;
        }
        return Math.Sqrt(sqDiff / values.Length);
    }

    private sealed class ContentionLoadScope : IDisposable {
        private readonly Process _proc;
        private readonly ProcessPriorityClass _prevProcPrio;
        private readonly ThreadPriority _prevThreadPrio;
        private readonly List<Thread> _workers;
        private readonly CountdownEvent _ready;
        private UIntPtr _prevAff = UIntPtr.Zero;
        private int _stop = 0;
        private bool _timerSet = false;
        private bool _disposed = false;

        public ContentionLoadScope(
            bool optimized,
            int burnerThreads,
            ulong renderMask,
            ulong offloadMask,
            int settleMs
        ) {
            _proc = Process.GetCurrentProcess();
            _prevProcPrio = _proc.PriorityClass;
            _prevThreadPrio = Thread.CurrentThread.Priority;
            UIntPtr allMask = new UIntPtr(unchecked((ulong)_proc.ProcessorAffinity.ToInt64()));
            _workers = new List<Thread>(burnerThreads);
            _ready = new CountdownEvent(burnerThreads);

            try {
                if (optimized) {
                    _proc.PriorityClass = ProcessPriorityClass.High;
                    SetHalfMsTimer(true);
                    _timerSet = true;
                }

                for (int w = 0; w < burnerThreads; w++) {
                    Thread t = new Thread(delegate() {
                        if (optimized) {
                            SetThreadAffinityMask(GetCurrentThread(), new UIntPtr(offloadMask));
                            Thread.CurrentThread.Priority = ThreadPriority.BelowNormal;
                        }
                        _ready.Signal();
                        double dummy = 1.0;
                        while (Volatile.Read(ref _stop) == 0) {
                            dummy = BurnWork(120000);
                        }
                        GC.KeepAlive(dummy);
                    });
                    t.IsBackground = true;
                    t.Start();
                    _workers.Add(t);
                }
                _ready.Wait();
                Thread.Sleep(settleMs);

                if (optimized) {
                    _prevAff = SetThreadAffinityMask(GetCurrentThread(), new UIntPtr(renderMask));
                    Thread.CurrentThread.Priority = ThreadPriority.Highest;
                } else {
                    _prevAff = SetThreadAffinityMask(GetCurrentThread(), allMask);
                }
            } catch {
                Dispose();
                throw;
            }
        }

        public void Dispose() {
            if (_disposed) return;
            _disposed = true;
            Thread.CurrentThread.Priority = _prevThreadPrio;
            if (_prevAff != UIntPtr.Zero) {
                SetThreadAffinityMask(GetCurrentThread(), _prevAff);
            }
            Volatile.Write(ref _stop, 1);
            for (int i = 0; i < _workers.Count; i++) {
                _workers[i].Join(1000);
            }
            _ready.Dispose();
            if (_timerSet) {
                SetHalfMsTimer(false);
            }
            try { _proc.PriorityClass = _prevProcPrio; } catch { }
        }
    }

    public static FramePacingMetrics MeasureContentionPacing(
        bool optimized,
        int frames,
        int burnerThreads,
        ulong renderMask,
        ulong offloadMask
    ) {
        double[] frameTimes = new double[frames];
        Stopwatch totalSw;

        using (new ContentionLoadScope(optimized, burnerThreads, renderMask, offloadMask, 60)) {
            // Warmup 25 iterations
            for (int i = 0; i < 25; i++) {
                double d = BurnWork(220000);
                GC.KeepAlive(d);
            }

            totalSw = Stopwatch.StartNew();
            Stopwatch frameSw = new Stopwatch();
            double blackhole = 0;
            for (int f = 0; f < frames; f++) {
                frameSw.Restart();
                blackhole += BurnWork(220000);
                Thread.Sleep(1);
                frameSw.Stop();
                frameTimes[f] = frameSw.Elapsed.TotalMilliseconds;
            }
            totalSw.Stop();
            GC.KeepAlive(blackhole);
        }

        double[] sorted = new double[frames];
        Array.Copy(frameTimes, sorted, frames);
        Array.Sort(sorted); // ascending ms; slowest frames are at the end

        double mean;
        double stdDev = ComputeStdDev(frameTimes, out mean);

        int onePctCount = Math.Max(1, (int)Math.Ceiling(frames * 0.01));
        double onePctSum = 0;
        for (int i = frames - onePctCount; i < frames; i++) onePctSum += sorted[i];
        double onePctAvgMs = onePctSum / onePctCount;

        int pointOneCount = Math.Max(1, (int)Math.Ceiling(frames * 0.001));
        double pointOneSum = 0;
        for (int i = frames - pointOneCount; i < frames; i++) pointOneSum += sorted[i];
        double pointOneAvgMs = pointOneSum / pointOneCount;

        FramePacingMetrics m;
        m.Frames = frames;
        m.AvgFrameMs = mean;
        m.AvgFps = frames / (totalSw.Elapsed.TotalSeconds);
        m.OnePctLowFps = 1000.0 / Math.Max(0.01, onePctAvgMs);
        m.PointOnePctLowFps = 1000.0 / Math.Max(0.01, pointOneAvgMs);
        m.MaxSpikeMs = sorted[frames - 1];
        m.JitterStdDevMs = stdDev;
        return m;
    }

    private static int _stopSibling = 0;

    public static ThroughputMetrics MeasureSmtThroughput(
        bool purePhysical,
        int iterations,
        ulong renderMask,
        ulong siblingMask
    ) {
        Volatile.Write(ref _stopSibling, 0);
        Thread sibling = new Thread(delegate() {
            SetThreadAffinityMask(GetCurrentThread(), new UIntPtr(siblingMask));
            double dummy = 1.0;
            while (Volatile.Read(ref _stopSibling) == 0) {
                dummy = BurnWork(120000);
            }
            GC.KeepAlive(dummy);
        });

        UIntPtr targetMask = new UIntPtr(renderMask);
        UIntPtr prev = UIntPtr.Zero;
        try {
            if (!purePhysical) {
                sibling.IsBackground = true;
                sibling.Start();
                Thread.Sleep(40);
            }
            prev = SetThreadAffinityMask(GetCurrentThread(), targetMask);
            double sink = 0;
            // warmup
            for (int i = 0; i < 20; i++) sink += BurnWork(200000);

            Stopwatch sw = Stopwatch.StartNew();
            for (int i = 0; i < iterations; i++) {
                sink += BurnWork(200000);
            }
            sw.Stop();
            GC.KeepAlive(sink);

            ThroughputMetrics tm;
            tm.ElapsedMs = sw.Elapsed.TotalMilliseconds;
            tm.FramesPerSec = iterations / sw.Elapsed.TotalSeconds;
            return tm;
        } finally {
            Volatile.Write(ref _stopSibling, 1);
            if (sibling.IsAlive) sibling.Join(1000);
            if (prev != UIntPtr.Zero) SetThreadAffinityMask(GetCurrentThread(), prev);
        }
    }

    public static WakeupMetrics MeasureLoadedWakeup(
        bool optimized,
        int samples,
        int burnerThreads,
        ulong renderMask,
        ulong offloadMask
    ) {
        double[] vals = new double[samples];
        TimerSnapshot snap;

        using (new ContentionLoadScope(optimized, burnerThreads, renderMask, offloadMask, 50)) {
            snap = QueryTimer();

            Stopwatch sw = new Stopwatch();
            for (int i = 0; i < samples; i++) {
                sw.Restart();
                Thread.Sleep(1);
                sw.Stop();
                vals[i] = sw.Elapsed.TotalMilliseconds;
            }
        }

        double[] sorted = new double[samples];
        Array.Copy(vals, sorted, samples);
        Array.Sort(sorted);

        double mean;
        double stdDev = ComputeStdDev(vals, out mean);
        int p99Idx = Math.Min(samples - 1, (int)Math.Floor(samples * 0.99));

        WakeupMetrics wm;
        wm.QueryTimerMs = snap.CurrentMs;
        wm.AvgWakeupMs = mean;
        wm.P99WakeupMs = sorted[p99Idx];
        wm.StdDevMs = stdDev;
        return wm;
    }
}
"@

Add-Type -TypeDefinition $benchSource -Language CSharp

function Get-Median([double[]]$arr) {
    $s = $arr | Sort-Object
    $n = $s.Count
    if ($n -eq 0) { return 0.0 }
    if (($n % 2) -eq 1) { return [double]$s[[int][Math]::Floor($n / 2)] }
    return ([double]$s[($n / 2) - 1] + [double]$s[$n / 2]) / 2.0
}

$cpuInfo = Get-CimInstance Win32_Processor | Select-Object -First 1
$allGpus = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch "Basic Display" }
$gpuInfo = $allGpus | Where-Object { $_.Name -match "NVIDIA|GeForce|RTX|GTX|Radeon RX|Intel Arc" } | Select-Object -First 1
if (-not $gpuInfo) { $gpuInfo = $allGpus | Select-Object -First 1 }
$gpuName = if ($gpuInfo -and $gpuInfo.Name) { $gpuInfo.Name.Trim() } else { "Unknown GPU" }
$dimmBytes = (Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum
if ($dimmBytes -and $dimmBytes -gt 0) {
    $ramGb = [Math]::Round($dimmBytes / 1GB)
} else {
    $ramGb = [Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
}
$osInfo = Get-CimInstance Win32_OperatingSystem
$logicalCount = [int]$cpuInfo.NumberOfLogicalProcessors
$timerSpec = [ApexCoreBenchmarkRunner]::QueryTimer()

# Choose golden physical non-Core-0 mask (Core #1 or #2 = logical 2 or 4)
# Offload mask targets upper logical half without overlapping renderMask
$renderBit = if ($logicalCount -ge 6) { 4 } elseif ($logicalCount -ge 4) { 2 } else { 0 }
$renderMask = [uint64]([uint64]1 -shl $renderBit)
$siblingBit = if ($logicalCount -gt ($renderBit + 1)) { $renderBit + 1 } else { $renderBit }
$siblingMask = [uint64]([uint64]1 -shl $siblingBit)

$offloadStart = [Math]::Max(1, [int]($logicalCount / 2))
[uint64]$offloadMask = 0
for ($i = $offloadStart; $i -lt [Math]::Min($logicalCount, 64); $i++) {
    if ($i -ne $renderBit) {
        $offloadMask = $offloadMask -bor ([uint64]1 -shl $i)
    }
}
if (($offloadMask -band $renderMask) -ne 0) {
    $offloadMask = [uint64]($offloadMask -bxor $renderMask)
}
if ($offloadMask -eq 0) {
    $fallbackBit = if ($renderBit -gt 0) { 0 } elseif ($logicalCount -ge 2) { 1 } else { 0 }
    $offloadMask = [uint64]([uint64]1 -shl $fallbackBit)
}

Write-Host ""
Write-Host "=== ApexCore Reproducible Hardware Benchmark ($Trials Trials, Median) ===" -ForegroundColor Cyan
Write-Host ("CPU : {0} ({1}C/{2}T)" -f $cpuInfo.Name.Trim(), $cpuInfo.NumberOfCores, $logicalCount)
Write-Host ("GPU : {0}" -f $gpuName)
Write-Host ("RAM : {0} GB | OS: {1} (Build {2})" -f $ramGb, $osInfo.Caption.Trim(), $osInfo.BuildNumber)
Write-Host ("Masks: Render=0x{0:X} | SMT Sibling=0x{1:X} | Background Offload=0x{2:X}" -f $renderMask, $siblingMask, $offloadMask)
Write-Host ("Timers: Hardware Min={0:N3} ms | Hardware Max={1:N3} ms | Pre-Run OS={2:N3} ms" -f $timerSpec.MinMs, $timerSpec.MaxMs, $timerSpec.CurrentMs)
Write-Host ""

# Trial accumulators
$t1Base = @(); $t1Opt = @()
$t2Base = @(); $t2Opt = @()
$t3Base = @(); $t3Opt = @()

for ($t = 1; $t -le $Trials; $t++) {
    Write-Host ("Running Trial {0}/{1}..." -f $t, $Trials) -ForegroundColor DarkGray
    $t3Base += [ApexCoreBenchmarkRunner]::MeasureLoadedWakeup($false, 120, [Math]::Max(8, $logicalCount), $renderMask, $offloadMask)
    $t3Opt  += [ApexCoreBenchmarkRunner]::MeasureLoadedWakeup($true,  120, [Math]::Max(8, $logicalCount), $renderMask, $offloadMask)

    $t1Base += [ApexCoreBenchmarkRunner]::MeasureContentionPacing($false, 400, [Math]::Max(8, $logicalCount), $renderMask, $offloadMask)
    $t1Opt  += [ApexCoreBenchmarkRunner]::MeasureContentionPacing($true,  400, [Math]::Max(8, $logicalCount), $renderMask, $offloadMask)

    $t2Base += [ApexCoreBenchmarkRunner]::MeasureSmtThroughput($false, 1000, $renderMask, $siblingMask)
    $t2Opt  += [ApexCoreBenchmarkRunner]::MeasureSmtThroughput($true,  1000, $renderMask, $siblingMask)
}

$timerDefaultMinMs = [Math]::Round($timerSpec.MinMs, 3)
$timerActiveOptMs  = [Math]::Round((Get-Median ($t3Opt | ForEach-Object { $_.QueryTimerMs })), 3)
$timerPreLockedMs  = [Math]::Round($timerSpec.CurrentMs, 3)

$res = [ordered]@{
    hardware = [ordered]@{
        cpu = $cpuInfo.Name.Trim()
        cores = [int]$cpuInfo.NumberOfCores
        threads = $logicalCount
        gpu = $gpuName
        ram_gb = [int]$ramGb
        os = $osInfo.Caption.Trim()
        build = $osInfo.BuildNumber
    }
    trials = $Trials
    test1_contention = [ordered]@{
        baseline_avg_fps     = [Math]::Round((Get-Median ($t1Base | ForEach-Object { $_.AvgFps })), 1)
        optimized_avg_fps    = [Math]::Round((Get-Median ($t1Opt  | ForEach-Object { $_.AvgFps })), 1)
        baseline_1pct_low    = [Math]::Round((Get-Median ($t1Base | ForEach-Object { $_.OnePctLowFps })), 1)
        optimized_1pct_low   = [Math]::Round((Get-Median ($t1Opt  | ForEach-Object { $_.OnePctLowFps })), 1)
        baseline_01pct_low   = [Math]::Round((Get-Median ($t1Base | ForEach-Object { $_.PointOnePctLowFps })), 1)
        optimized_01pct_low  = [Math]::Round((Get-Median ($t1Opt  | ForEach-Object { $_.PointOnePctLowFps })), 1)
        baseline_jitter_ms   = [Math]::Round((Get-Median ($t1Base | ForEach-Object { $_.JitterStdDevMs })), 3)
        optimized_jitter_ms  = [Math]::Round((Get-Median ($t1Opt  | ForEach-Object { $_.JitterStdDevMs })), 3)
        baseline_max_spike   = [Math]::Round((Get-Median ($t1Base | ForEach-Object { $_.MaxSpikeMs })), 2)
        optimized_max_spike  = [Math]::Round((Get-Median ($t1Opt  | ForEach-Object { $_.MaxSpikeMs })), 2)
    }
    test2_smt = [ordered]@{
        baseline_fps  = [Math]::Round((Get-Median ($t2Base | ForEach-Object { $_.FramesPerSec })), 1)
        optimized_fps = [Math]::Round((Get-Median ($t2Opt  | ForEach-Object { $_.FramesPerSec })), 1)
    }
    test3_timer = [ordered]@{
        os_default_min_ms     = $timerDefaultMinMs
        pre_locked_current_ms = $timerPreLockedMs
        apexcore_active_ms    = $timerActiveOptMs
        baseline_wakeup_ms    = [Math]::Round((Get-Median ($t3Base | ForEach-Object { $_.AvgWakeupMs })), 3)
        optimized_wakeup_ms   = [Math]::Round((Get-Median ($t3Opt  | ForEach-Object { $_.AvgWakeupMs })), 3)
        baseline_p99_ms       = [Math]::Round((Get-Median ($t3Base | ForEach-Object { $_.P99WakeupMs })), 3)
        optimized_p99_ms      = [Math]::Round((Get-Median ($t3Opt  | ForEach-Object { $_.P99WakeupMs })), 3)
    }
}

$avgFpsMult   = [Math]::Round($res.test1_contention.optimized_avg_fps / [Math]::Max(0.1, $res.test1_contention.baseline_avg_fps), 2)
$onePctMult   = [Math]::Round($res.test1_contention.optimized_1pct_low / [Math]::Max(0.1, $res.test1_contention.baseline_1pct_low), 2)
$zeroOneMult  = [Math]::Round($res.test1_contention.optimized_01pct_low / [Math]::Max(0.1, $res.test1_contention.baseline_01pct_low), 2)
$jitterMult   = [Math]::Round($res.test1_contention.baseline_jitter_ms / [Math]::Max(0.001, $res.test1_contention.optimized_jitter_ms), 2)
$smtGainPct   = [Math]::Round((($res.test2_smt.optimized_fps - $res.test2_smt.baseline_fps) / [Math]::Max(0.1, $res.test2_smt.baseline_fps)) * 100.0, 1)
$timerMult    = [Math]::Round($timerDefaultMinMs / [Math]::Max(0.001, $timerActiveOptMs), 2)
$wakeupMult   = [Math]::Round($res.test3_timer.baseline_wakeup_ms / [Math]::Max(0.001, $res.test3_timer.optimized_wakeup_ms), 2)
$p99Mult      = [Math]::Round($res.test3_timer.baseline_p99_ms / [Math]::Max(0.001, $res.test3_timer.optimized_p99_ms), 2)

$res["multipliers"] = [ordered]@{
    avg_fps_mult = $avgFpsMult
    one_pct_low_mult = $onePctMult
    point_one_pct_low_mult = $zeroOneMult
    jitter_reduction_mult = $jitterMult
    smt_throughput_gain_pct = $smtGainPct
    timer_precision_mult = $timerMult
    wakeup_speedup_mult = $wakeupMult
    wakeup_p99_speedup_mult = $p99Mult
}

Write-Host ""
Write-Host ("Test 1 (16-Thread Contention): Avg FPS {0} -> {1} ({2}x) | 1% Low {3} -> {4} ({5}x) | 0.1% Low {6} -> {7} ({8}x) | Jitter {9} -> {10} ms ({11}x)" -f `
    $res.test1_contention.baseline_avg_fps, $res.test1_contention.optimized_avg_fps, $avgFpsMult, `
    $res.test1_contention.baseline_1pct_low, $res.test1_contention.optimized_1pct_low, $onePctMult, `
    $res.test1_contention.baseline_01pct_low, $res.test1_contention.optimized_01pct_low, $zeroOneMult, `
    $res.test1_contention.baseline_jitter_ms, $res.test1_contention.optimized_jitter_ms, $jitterMult) -ForegroundColor Green

Write-Host ("Test 2 (Pure Physical vs SMT): {0} -> {1} FPS (+{2}%)" -f `
    $res.test2_smt.baseline_fps, $res.test2_smt.optimized_fps, $smtGainPct) -ForegroundColor Green

Write-Host ("Test 3 (NTAPI Timer & Loaded Sleep(1)): OS Default {0} -> {1} ms ({2}x) | Loaded Avg {3} -> {4} ms ({5}x) | P99 {6} -> {7} ms ({8}x)" -f `
    $res.test3_timer.os_default_min_ms, $res.test3_timer.apexcore_active_ms, $timerMult, `
    $res.test3_timer.baseline_wakeup_ms, $res.test3_timer.optimized_wakeup_ms, $wakeupMult, `
    $res.test3_timer.baseline_p99_ms, $res.test3_timer.optimized_p99_ms, $p99Mult) -ForegroundColor Green

$jsonStr = $res | ConvertTo-Json -Depth 5
if ($JsonOut -ne "") {
    Set-Content -Path $JsonOut -Value $jsonStr -Encoding UTF8
}
Write-Host ""
Write-Host "JSON Summary:" -ForegroundColor DarkGray
Write-Host $jsonStr
