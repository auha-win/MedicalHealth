import type { WallCollider } from "./threeHospitalBuilder";

export interface PlanarPoint {
  x: number;
  z: number;
}

export interface PlanarBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const CONTACT_EPSILON = 1e-5;
const RESOLVE_PASSES = 4;

/**
 * Pushes a walking player's circular footprint out of every wall / furniture
 * AABB on the current floor. Multiple passes make corner contacts settle instead
 * of pushing out of one wall and immediately back into its neighbour.
 */
export function resolveFirstPersonPosition(
  desired: PlanarPoint,
  floor: number,
  colliders: readonly WallCollider[],
  radius: number,
  bounds?: PlanarBounds
): PlanarPoint {
  let x = desired.x;
  let z = desired.z;

  if (bounds) {
    x = Math.max(bounds.minX, Math.min(bounds.maxX, x));
    z = Math.max(bounds.minZ, Math.min(bounds.maxZ, z));
  }

  for (let pass = 0; pass < RESOLVE_PASSES; pass++) {
    let adjusted = false;
    for (const collider of colliders) {
      if (collider.floor !== floor) continue;
      const closestX = Math.max(collider.minX, Math.min(x, collider.maxX));
      const closestZ = Math.max(collider.minZ, Math.min(z, collider.maxZ));
      const dx = x - closestX;
      const dz = z - closestZ;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq >= radius * radius) continue;

      if (distanceSq > CONTACT_EPSILON) {
        const distance = Math.sqrt(distanceSq);
        const push = radius - distance + CONTACT_EPSILON;
        x += (dx / distance) * push;
        z += (dz / distance) * push;
      } else {
        // The centre is inside the AABB: exit through the nearest face.
        const toLeft = x - collider.minX;
        const toRight = collider.maxX - x;
        const toTop = z - collider.minZ;
        const toBottom = collider.maxZ - z;
        const minPenetration = Math.min(toLeft, toRight, toTop, toBottom);
        if (minPenetration === toLeft) x = collider.minX - radius - CONTACT_EPSILON;
        else if (minPenetration === toRight) x = collider.maxX + radius + CONTACT_EPSILON;
        else if (minPenetration === toTop) z = collider.minZ - radius - CONTACT_EPSILON;
        else z = collider.maxZ + radius + CONTACT_EPSILON;
      }
      adjusted = true;
    }
    if (!adjusted) break;
  }

  if (bounds) {
    x = Math.max(bounds.minX, Math.min(bounds.maxX, x));
    z = Math.max(bounds.minZ, Math.min(bounds.maxZ, z));
  }

  return { x, z };
}

function rayAabbEntryDistance(
  originX: number,
  originZ: number,
  dirX: number,
  dirZ: number,
  maxDistance: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): number | null {
  let near = 0;
  let far = maxDistance;

  for (const axis of [
    { o: originX, d: dirX, min: minX, max: maxX },
    { o: originZ, d: dirZ, min: minZ, max: maxZ }
  ]) {
    if (Math.abs(axis.d) < 1e-8) {
      if (axis.o < axis.min || axis.o > axis.max) return null;
      continue;
    }
    let t1 = (axis.min - axis.o) / axis.d;
    let t2 = (axis.max - axis.o) / axis.d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    near = Math.max(near, t1);
    far = Math.min(far, t2);
    if (near > far) return null;
  }
  return near;
}

export interface ChaseCameraOptions {
  /** Extra clearance kept from wall faces, in metres. */
  padding?: number;
  /** Only obstacles at least this tall (above the floor) block the eye-level camera. */
  minObstacleHeight?: number;
  /** Do not place the camera closer than this to the collision; drop to the focus instead. */
  wallMargin?: number;
}

/**
 * Spring-arm style chase camera for auto-walk. The desired point trails the
 * patient by about 0.65m; if that point is behind a wall (especially while
 * rounding a corner), the arm shortens along the focus->desired segment so the
 * near plane never enters the architecture.
 */
export function resolveChaseCamera(
  focus: PlanarPoint,
  desired: PlanarPoint,
  floor: number,
  colliders: readonly WallCollider[],
  options: ChaseCameraOptions = {}
): PlanarPoint {
  const padding = options.padding ?? 0.28;
  const minObstacleHeight = options.minObstacleHeight ?? 1.5;
  const wallMargin = options.wallMargin ?? 0.06;

  const dx = desired.x - focus.x;
  const dz = desired.z - focus.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 1e-4) return { x: desired.x, z: desired.z };

  const dirX = dx / distance;
  const dirZ = dz / distance;
  let nearestHit = distance;
  let blocked = false;

  for (const collider of colliders) {
    if (collider.floor !== floor) continue;
    if ((collider.maxY ?? Number.POSITIVE_INFINITY) < minObstacleHeight) continue;
    const hit = rayAabbEntryDistance(
      focus.x,
      focus.z,
      dirX,
      dirZ,
      nearestHit,
      collider.minX - padding,
      collider.maxX + padding,
      collider.minZ - padding,
      collider.maxZ + padding
    );
    if (hit === null) continue;
    blocked = true;
    nearestHit = Math.min(nearestHit, hit);
  }

  if (!blocked) return { x: desired.x, z: desired.z };

  const safeDistance = Math.max(0, nearestHit - wallMargin);
  return {
    x: focus.x + dirX * safeDistance,
    z: focus.z + dirZ * safeDistance
  };
}
