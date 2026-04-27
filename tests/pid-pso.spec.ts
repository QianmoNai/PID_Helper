import { describe, expect, it } from "vitest";
import {
  advancePsoSwarm,
  createDefaultPsoOptions,
  createPsoSwarm,
  recordPsoParticleScore
} from "@shared/pid-pso";

describe("pid pso", () => {
  it("creates a swarm anchored on the seed pid", () => {
    const options = createDefaultPsoOptions(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      4
    );
    const swarm = createPsoSwarm(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      options,
      () => 0.5
    );

    expect(swarm).toHaveLength(4);
    expect(swarm[0]?.position).toEqual({
      p: 1.2,
      i: 0.35,
      d: 0.08
    });
  });

  it("keeps non-seed particles close to the current pid during initialization", () => {
    const seedPid = {
      p: 0.06,
      i: 0.066,
      d: 0.006
    };
    const options = createDefaultPsoOptions(seedPid, 4);
    const swarm = createPsoSwarm(seedPid, options, () => 1);
    const candidate = swarm[1]!.position;

    expect(candidate.p).toBeLessThan(options.positionBounds.p[1] / 2);
    expect(candidate.i).toBeLessThan(options.positionBounds.i[1] / 2);
    expect(candidate.d).toBeLessThan(options.positionBounds.d[1] / 2);
  });

  it("supports mock-friendly positive lower bounds for all PID terms", () => {
    const options = createDefaultPsoOptions(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      4,
      {
        p: 0.08,
        i: 0.015,
        d: 0.01
      }
    );

    expect(options.positionBounds).toEqual({
      p: [0.08, 2.45],
      i: [0.015, 0.722],
      d: [0.01, 0.168]
    });
  });

  it("uses conservative movement defaults to avoid aggressive PID jumps", () => {
    const options = createDefaultPsoOptions(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      4
    );

    expect(options.inertia).toBe(0.45);
    expect(options.cognitive).toBe(0.9);
    expect(options.social).toBe(0.95);
    expect(options.velocityBounds.p[1]).toBeLessThanOrEqual(0.14);
    expect(options.velocityBounds.i[1]).toBeLessThanOrEqual(0.04);
    expect(options.velocityBounds.d[1]).toBeLessThanOrEqual(0.01);
  });

  it("updates the particle best score when a better score is recorded", () => {
    const options = createDefaultPsoOptions(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      3
    );
    const particle = createPsoSwarm(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      options,
      () => 0.5
    )[1]!;

    const withScore = recordPsoParticleScore(particle, 9.5);
    const improved = recordPsoParticleScore(withScore, 8.8);

    expect(withScore.bestScore).toBe(9.5);
    expect(improved.bestScore).toBe(8.8);
  });

  it("advances particle positions within the configured bounds", () => {
    const options = createDefaultPsoOptions(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      3
    );
    const swarm = createPsoSwarm(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      options,
      () => 0.5
    ).map((particle, index) =>
      recordPsoParticleScore(particle, 10 - index)
    );

    const advanced = advancePsoSwarm(
      swarm,
      {
        p: 0.9,
        i: 0.3,
        d: 0.05
      },
      options,
      () => 0.5
    );

    expect(advanced).toHaveLength(3);
    for (const particle of advanced) {
      expect(particle.position.p).toBeGreaterThanOrEqual(options.positionBounds.p[0]);
      expect(particle.position.p).toBeLessThanOrEqual(options.positionBounds.p[1]);
      expect(particle.position.i).toBeGreaterThanOrEqual(options.positionBounds.i[0]);
      expect(particle.position.i).toBeLessThanOrEqual(options.positionBounds.i[1]);
      expect(particle.position.d).toBeGreaterThanOrEqual(options.positionBounds.d[0]);
      expect(particle.position.d).toBeLessThanOrEqual(options.positionBounds.d[1]);
    }
  });
});
