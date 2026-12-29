import { describe, expect, it } from "vitest";
import {
  resolveChaseCamera,
  resolveFirstPersonPosition,
  type PlanarBounds
} from "./firstPersonCollision";
import type { WallCollider } from "./threeHospitalBuilder";

const openBounds: PlanarBounds = { minX: -50, maxX: 50, minZ: -50, maxZ: 50 };

function distanceToCollider(point: { x: number; z: number }, collider: WallCollider): number {
  const closestX = Math.max(collider.minX, Math.min(point.x, collider.maxX));
  const closestZ = Math.max(collider.minZ, Math.min(point.z, collider.maxZ));
  return Math.hypot(point.x - closestX, point.z - closestZ);
}

describe("first-person collision", () => {
  it("keeps the circular body radius outside walls and ignores other floors", () => {
    const wall: WallCollider = {
      floor: 1,
      minX: 0,
      maxX: 0.4,
      minZ: -5,
      maxZ: 5,
      maxY: 3.45
    };
    const otherFloor = { ...wall, floor: 2 };

    const resolved = resolveFirstPersonPosition(
      { x: 0.2, z: 0 },
      1,
      [wall, otherFloor],
      0.46,
      openBounds
    );

    expect(distanceToCollider(resolved, wall)).toBeGreaterThanOrEqual(0.46 - 1e-4);
  });

  it("settles into a corner between two perpendicular walls instead of jittering into them", () => {
    const colliders: WallCollider[] = [
      { floor: 1, minX: -10, maxX: 0, minZ: -10, maxZ: 10, maxY: 3.4 },
      { floor: 1, minX: -10, maxX: 10, minZ: 0, maxZ: 1, maxY: 3.4 }
    ];

    const resolved = resolveFirstPersonPosition(
      { x: -0.1, z: -0.1 },
      1,
      colliders,
      0.46,
      openBounds
    );

    for (const collider of colliders) {
      expect(distanceToCollider(resolved, collider)).toBeGreaterThanOrEqual(0.46 - 1e-4);
    }
  });

  it("clamps the player inside the walkable floor footprint", () => {
    const bounds: PlanarBounds = { minX: -8, maxX: 8, minZ: -8, maxZ: 8 };
    const resolved = resolveFirstPersonPosition({ x: 20, z: -20 }, 1, [], 0.46, bounds);
    expect(resolved).toEqual({ x: 8, z: -8 });
  });

  it("shortens the auto-walk chase camera before a wall and ignores low furniture", () => {
    const wall: WallCollider = {
      floor: 1,
      minX: -1,
      maxX: 1,
      minZ: -3,
      maxZ: -1,
      maxY: 3.4
    };
    const camera = resolveChaseCamera(
      { x: 0, z: 0 },
      { x: 0, z: -2 },
      1,
      [wall],
      { padding: 0.28, minObstacleHeight: 1.5 }
    );
    // The expanded wall face sits at z = -1.28; the camera must stay in front of it.
    expect(camera.z).toBeGreaterThan(-1.28);
    expect(camera.z).toBeLessThan(0);

    const desk: WallCollider = {
      floor: 1,
      minX: -1,
      maxX: 1,
      minZ: -3,
      maxZ: -1,
      maxY: 1.05
    };
    const unobstructed = resolveChaseCamera(
      { x: 0, z: 0 },
      { x: 0, z: -2 },
      1,
      [desk],
      { padding: 0.28, minObstacleHeight: 1.5 }
    );
    expect(unobstructed).toEqual({ x: 0, z: -2 });
  });
});
