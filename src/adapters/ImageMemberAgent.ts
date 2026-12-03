import type { MemberStatus } from '@/adapters/CliMemberAgent';

interface ImageBridge {
  imageStatus?: () => Promise<{ id: string; label: string; up: boolean; detail: string }>;
  generateImage?: (o: {
    prompt: string;
    steps?: number;
    width?: number;
    height?: number;
  }) => Promise<{ ok: boolean; path: string; error: string | null }>;
}

function bridge(): ImageBridge | null {
  const b = (globalThis as { nodeDriverDesktop?: ImageBridge }).nodeDriverDesktop;
  return b && typeof b.generateImage === 'function' ? b : null;
}

export function hasImageMember(): boolean {
  return bridge() !== null;
}

/**
 * The image member's status.
 *
 * Reported even when the backend is down, WITH the remedy, because "Draw Things
 * is not in the roster" and "Draw Things is in the roster and switched off" are
 * different facts and only one of them is actionable.
 */
export async function imageMemberStatus(): Promise<MemberStatus | null> {
  const b = bridge();
  if (!b?.imageStatus) return null;
  try {
    const s = await b.imageStatus();
    return {
      id: s.id,
      label: s.label,
      state: s.up ? 'ready' : 'blocked',
      detail: s.detail,
      model: 'diffusion · txt2img',
      origin: 'local',
      capabilities: s.up ? ['image'] : [],
      // Ranked below the reasoning members: it is not who you want answering a
      // question, and it is the only member that can make a picture.
      rank: 50,
    };
  } catch {
    return null;
  }
}

export interface GeneratedImage {
  path: string;
  prompt: string;
}

/** Generate one image from a node's text. Returns the file it wrote. */
export async function generateImage(prompt: string): Promise<GeneratedImage> {
  const b = bridge();
  if (!b?.generateImage) throw new Error('no image backend on this build');
  const r = await b.generateImage({ prompt });
  if (!r.ok || !r.path) throw new Error(r.error ?? 'image generation failed');
  return { path: r.path, prompt };
}
