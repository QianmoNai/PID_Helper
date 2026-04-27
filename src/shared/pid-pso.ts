import type { PidValues } from "@shared/types";

export interface PsoMinimumPid {
  p?: number;
  i?: number;
  d?: number;
}

export interface PidBounds {
  p: [number, number];
  i: [number, number];
  d: [number, number];
}

export interface PsoOptions {
  swarmSize: number;
  inertia: number;
  cognitive: number;
  social: number;
  positionBounds: PidBounds;
  velocityBounds: PidBounds;
}

export interface PsoParticle {
  id: string;
  position: PidValues;
  velocity: PidValues;
  bestPosition: PidValues;
  bestScore: number;
  score?: number;
}

type RandomLike = () => number;

const clonePid = (pid: PidValues): PidValues => ({
  p: pid.p,
  i: pid.i,
  d: pid.d
});

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const clampPid = (pid: PidValues, bounds: PidBounds): PidValues => ({
  p: Number(clamp(pid.p, bounds.p[0], bounds.p[1]).toFixed(3)),
  i: Number(clamp(pid.i, bounds.i[0], bounds.i[1]).toFixed(3)),
  d: Number(clamp(pid.d, bounds.d[0], bounds.d[1]).toFixed(3))
});

const randomBetween = (min: number, max: number, random: RandomLike): number =>
  min + (max - min) * random();

const randomVelocity = (
  bounds: [number, number],
  random: RandomLike
): number => Number(randomBetween(bounds[0], bounds[1], random).toFixed(3));

const createInitializationBounds = (
  seedPid: PidValues,
  positionBounds: PidBounds
): PidBounds => {
  const around = (
    value: number,
    decreaseRatio: number,
    increaseRatio: number,
    fallbackDecrease: number,
    fallbackIncrease: number,
    bounds: [number, number]
  ): [number, number] => {
    const decreaseSpan = Math.max(Math.abs(value) * decreaseRatio, fallbackDecrease);
    const increaseSpan = Math.max(Math.abs(value) * increaseRatio, fallbackIncrease);
    return [
      Number(clamp(value - decreaseSpan, bounds[0], bounds[1]).toFixed(3)),
      Number(clamp(value + increaseSpan, bounds[0], bounds[1]).toFixed(3))
    ];
  };

  return {
    p: around(seedPid.p, 0.35, 0.2, 0.18, 0.1, positionBounds.p),
    i: around(seedPid.i, 0.45, 0.15, 0.12, 0.06, positionBounds.i),
    d: around(seedPid.d, 0.35, 0.2, 0.025, 0.015, positionBounds.d)
  };
};

const createPositionBounds = (
  seedPid: PidValues,
  minimumPid: PsoMinimumPid = {}
): PidBounds => ({
  p: [
    Number((minimumPid.p ?? 0).toFixed(3)),
    Number(Math.max(seedPid.p * 1.75 + 0.35, (minimumPid.p ?? 0) + 0.45).toFixed(3))
  ],
  i: [
    Number((minimumPid.i ?? 0).toFixed(3)),
    Number(Math.max(seedPid.i * 1.55 + 0.18, (minimumPid.i ?? 0) + 0.25).toFixed(3))
  ],
  d: [
    Number((minimumPid.d ?? 0).toFixed(3)),
    Number(Math.max(seedPid.d * 1.6 + 0.04, (minimumPid.d ?? 0) + 0.06).toFixed(3))
  ]
});

const createVelocityBounds = (bounds: PidBounds): PidBounds => {
  const fromSpan = ([min, max]: [number, number]): [number, number] => {
    const span = Math.max(max - min, 0.02);
    const velocity = Number((span * 0.055).toFixed(3));
    return [-velocity, velocity];
  };

  return {
    p: fromSpan(bounds.p),
    i: fromSpan(bounds.i),
    d: fromSpan(bounds.d)
  };
};

export const createDefaultPsoOptions = (
  seedPid: PidValues,
  swarmSize: number,
  minimumPid: PsoMinimumPid = {}
): PsoOptions => {
  const positionBounds = createPositionBounds(seedPid, minimumPid);

  return {
    swarmSize,
    inertia: 0.45,
    cognitive: 0.9,
    social: 0.95,
    positionBounds,
    velocityBounds: createVelocityBounds(positionBounds)
  };
};

export const createPsoSwarm = (
  seedPid: PidValues,
  options: PsoOptions,
  random: RandomLike = Math.random
): PsoParticle[] => {
  const swarm: PsoParticle[] = [];
  const initializationBounds = createInitializationBounds(seedPid, options.positionBounds);

  for (let index = 0; index < options.swarmSize; index += 1) {
    const position =
      index === 0
        ? clampPid(seedPid, options.positionBounds)
        : clampPid(
            {
              p: randomBetween(
                initializationBounds.p[0],
                initializationBounds.p[1],
                random
              ),
              i: randomBetween(
                initializationBounds.i[0],
                initializationBounds.i[1],
                random
              ),
              d: randomBetween(
                initializationBounds.d[0],
                initializationBounds.d[1],
                random
              )
            },
            options.positionBounds
          );

    const velocity: PidValues =
      index === 0
        ? { p: 0, i: 0, d: 0 }
        : {
            p: randomVelocity(options.velocityBounds.p, random),
            i: randomVelocity(options.velocityBounds.i, random),
            d: randomVelocity(options.velocityBounds.d, random)
          };

    swarm.push({
      id: `particle-${index + 1}`,
      position,
      velocity,
      bestPosition: clonePid(position),
      bestScore: Number.POSITIVE_INFINITY
    });
  }

  return swarm;
};

export const recordPsoParticleScore = (
  particle: PsoParticle,
  score: number
): PsoParticle => {
  const improved = score < particle.bestScore;

  return {
    ...particle,
    score,
    bestScore: improved ? score : particle.bestScore,
    bestPosition: improved ? clonePid(particle.position) : clonePid(particle.bestPosition)
  };
};

export const advancePsoSwarm = (
  particles: PsoParticle[],
  globalBestPosition: PidValues,
  options: PsoOptions,
  random: RandomLike = Math.random
): PsoParticle[] =>
  particles.map((particle) => {
    const nextVelocity: PidValues = {
      p: Number(
        clamp(
          options.inertia * particle.velocity.p +
            options.cognitive * random() * (particle.bestPosition.p - particle.position.p) +
            options.social * random() * (globalBestPosition.p - particle.position.p),
          options.velocityBounds.p[0],
          options.velocityBounds.p[1]
        ).toFixed(3)
      ),
      i: Number(
        clamp(
          options.inertia * particle.velocity.i +
            options.cognitive * random() * (particle.bestPosition.i - particle.position.i) +
            options.social * random() * (globalBestPosition.i - particle.position.i),
          options.velocityBounds.i[0],
          options.velocityBounds.i[1]
        ).toFixed(3)
      ),
      d: Number(
        clamp(
          options.inertia * particle.velocity.d +
            options.cognitive * random() * (particle.bestPosition.d - particle.position.d) +
            options.social * random() * (globalBestPosition.d - particle.position.d),
          options.velocityBounds.d[0],
          options.velocityBounds.d[1]
        ).toFixed(3)
      )
    };

    const nextPosition = clampPid(
      {
        p: particle.position.p + nextVelocity.p,
        i: particle.position.i + nextVelocity.i,
        d: particle.position.d + nextVelocity.d
      },
      options.positionBounds
    );

    return {
      ...particle,
      position: nextPosition,
      velocity: nextVelocity,
      bestPosition: clonePid(particle.bestPosition)
    };
  });
