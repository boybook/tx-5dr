import { CWDecoderErrorCodeSchema } from '@tx5dr/contracts';

const DEFAULT_RUNTIME_BACKENDS = ['cpu'] as const;

export function normalizeCWDecoderRuntimeBackends(
  value: unknown,
  fallback: readonly string[] = DEFAULT_RUNTIME_BACKENDS,
): string[] {
  const runtimes = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  return runtimes.length > 0 ? runtimes : [...fallback];
}

export function normalizeSelectedCWDecoderRuntimeBackend(
  selected: string,
  options: readonly string[],
): string {
  if (options.includes(selected)) return selected;
  return options[0] ?? 'cpu';
}

export function getCWDecoderRuntimeLabel(runtime: string): string {
  switch (runtime) {
    case 'cpu':
      return 'CPU';
    case 'coreml':
      return 'CoreML';
    case 'cuda':
      return 'CUDA';
    case 'webgpu':
      return 'WebGPU';
    case 'directml':
      return 'DirectML';
    case 'wasm':
      return 'WASM';
    default:
      return runtime;
  }
}

export function getCWDecoderRuntimeDescription(runtime: string): string | null {
  switch (runtime) {
    case 'cuda':
      return 'Requires the NVIDIA driver and CUDA 13; on deb/rpm, run sudo tx5dr cuda install.';
    case 'webgpu':
      return 'Experimental ONNX Runtime WebGPU execution provider.';
    case 'coreml':
      return 'macOS CoreML acceleration on supported Apple devices.';
    case 'cpu':
      return 'Portable CPU execution provider.';
    default:
      return null;
  }
}

/** i18n key for a decoder error code the server marks as user-explainable, else null. */
export function getCWDecoderErrorMessageKey(code: unknown): string | null {
  const parsed = CWDecoderErrorCodeSchema.safeParse(code);
  return parsed.success ? `cw.decoder.errors.${parsed.data}` : null;
}
