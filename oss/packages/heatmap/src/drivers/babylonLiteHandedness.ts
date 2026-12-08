import { createFreeCamera } from "@babylonjs/lite";

/**
 * Whether the host's Babylon Lite build is right-handed.
 *
 * Lite is left-handed unless the app is bundled with the `babylon-lite-rh` resolve condition. It doesn't
 * export which one it is, but its cameras show it: they look down the +Z axis of their world matrix, or
 * down −Z in a right-handed build. This one looks along world +Z, and needs no scene or GPU.
 */
export function isLiteRightHanded(): boolean {
  const { worldMatrix } = createFreeCamera({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  return (worldMatrix as unknown as ArrayLike<number>)[10]! < 0;
}
