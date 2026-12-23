/**
 * relay/system-proxy —— Windows 系统代理（PAC/自动配置脚本）的读取、应用与恢复。
 * 仅在开关开启时把 AutoConfigURL 指向本机代理的 /proxy.pac；恢复时还原开启前快照。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { RelaySystemProxySnapshot } from './types.js'

const execFileAsync = promisify(execFile) as unknown as (
  file: string,
  args: string[],
  options: { windowsHide?: boolean; timeout?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>

const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const REG = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

const REFRESH_CS = [
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class DafeiyuRelayWinInetRefresh { [DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength); public static void Go(){ InternetSetOption(IntPtr.Zero, 39, IntPtr.Zero, 0); InternetSetOption(IntPtr.Zero, 37, IntPtr.Zero, 0); } }'",
  '[DafeiyuRelayWinInetRefresh]::Go()',
].join('\n')

export interface SystemProxyController {
  supported(): boolean
  read(): Promise<RelaySystemProxySnapshot>
  applyPac(url: string): Promise<void>
  restore(snapshot: RelaySystemProxySnapshot): Promise<void>
}

export function createWindowsSystemProxy(): SystemProxyController {
  const runPs = async (script: string, env?: Record<string, string>): Promise<string> => {
    const out = await execFileAsync(
      PS,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, env: { ...process.env, ...(env ?? {}) } },
    )
    return String(out.stdout ?? '').trim()
  }
  return {
    supported(): boolean {
      return process.platform === 'win32'
    },
    async read(): Promise<RelaySystemProxySnapshot> {
      const script = [
        "$ErrorActionPreference='Stop'",
        "$reg='" + REG + "'",
        '$p=Get-ItemProperty -Path $reg -ErrorAction SilentlyContinue',
        '$o=[ordered]@{',
        "  AutoConfigURL=[string]$p.AutoConfigURL;",
        "  ProxyEnable=[int]$p.ProxyEnable;",
        "  ProxyServer=[string]$p.ProxyServer;",
        "  ProxyOverride=[string]$p.ProxyOverride",
        '}',
        '$o | ConvertTo-Json -Compress',
      ].join('\n')
      const raw = await runPs(script)
      const parsed = JSON.parse(raw) as Record<string, unknown>
      return {
        AutoConfigURL: typeof parsed.AutoConfigURL === 'string' ? parsed.AutoConfigURL : '',
        ProxyEnable: typeof parsed.ProxyEnable === 'number' ? parsed.ProxyEnable : 0,
        ProxyServer: typeof parsed.ProxyServer === 'string' ? parsed.ProxyServer : '',
        ProxyOverride: typeof parsed.ProxyOverride === 'string' ? parsed.ProxyOverride : '',
      }
    },
    async applyPac(url: string): Promise<void> {
      const script = [
        "$ErrorActionPreference='Stop'",
        "$reg='" + REG + "'",
        'Set-ItemProperty -Path $reg -Name AutoConfigURL -Value $env:RELAY_PAC_URL -Type String',
        'Set-ItemProperty -Path $reg -Name ProxyEnable -Value 0 -Type DWord',
        REFRESH_CS,
      ].join('\n')
      await runPs(script, { RELAY_PAC_URL: url })
    },
    async restore(snapshot: RelaySystemProxySnapshot): Promise<void> {
      const script = [
        "$ErrorActionPreference='Stop'",
        "$reg='" + REG + "'",
        '$s=$env:RELAY_RESTORE_JSON | ConvertFrom-Json',
        'function Set-Str([string]$name, [string]$val) {',
        '  if ([string]::IsNullOrEmpty($val)) { Remove-ItemProperty -Path $reg -Name $name -ErrorAction SilentlyContinue }',
        '  else { Set-ItemProperty -Path $reg -Name $name -Value $val -Type String }',
        '}',
        "Set-Str 'AutoConfigURL' ([string]$s.AutoConfigURL)",
        "Set-Str 'ProxyServer' ([string]$s.ProxyServer)",
        "Set-Str 'ProxyOverride' ([string]$s.ProxyOverride)",
        '$pe = 0; if ($null -ne $s.ProxyEnable) { $pe = [int]$s.ProxyEnable }',
        "Set-ItemProperty -Path $reg -Name ProxyEnable -Value $pe -Type DWord",
        REFRESH_CS,
      ].join('\n')
      await runPs(script, { RELAY_RESTORE_JSON: JSON.stringify(snapshot) })
    },
  }
}
