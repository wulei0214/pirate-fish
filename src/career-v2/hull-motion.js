import * as THREE from 'three';
import { HELM } from './helm.js';
import { WORLD } from './world.js';

// GLB × .92：静水时龙骨在 -.334，舷缘在 .296～.406；艏朝局部 +Z。
const REST_Y = -.04;
const clamp = THREE.MathUtils.clamp;

export function createHullMotion() {
  let lastTime, lastDock, lastX, lastZ, lastHeading, lastSpeed, pose;
  return ({ boat, docked, time, wave = 0, heightAt }) => {
    const { x, z, heading, speed = 0 } = boat;
    const dt = time - lastTime;
    const reset = !pose || dt < 0 || dt > .5 || docked !== lastDock || Math.hypot(x - lastX, z - lastZ) > 8;
    if (!reset && dt === 0) return pose;

    if (docked) {
      // 泊位在海面护岸区内，水面为零；系缆和船舷共用静水高度。
      pose = { y: REST_Y, pitch: 0, roll: 0 };
    } else {
      const fx = Math.sin(heading), fz = Math.cos(heading);
      const center = heightAt(x, z);
      const bow = heightAt(x + 2.3 * fx, z + 2.3 * fz), stern = heightAt(x - 2.3 * fx, z - 2.3 * fz);
      const right = heightAt(x + .84 * fz, z - .84 * fx), left = heightAt(x - .84 * fz, z + .84 * fx);
      const along = -Math.atan((bow - stern) / 4.6), across = Math.atan((right - left) / 1.68);
      const drive = clamp(speed / HELM.engineSpeed, -1, 1);
      const thrust = reset ? 0 : clamp((speed - lastSpeed) / (dt * HELM.cruiseAcceleration), -.5, 1);
      const turn = heading - lastHeading;
      const rudder = reset ? 0 : clamp(Math.atan2(Math.sin(turn), Math.cos(turn)) / (dt * HELM.turnRate), -1, 1);
      const pitchTarget = along - .026 * drive - .042 * thrust;
      const rollTarget = across + .115 * rudder * drive;
      // 急浪时缩短跟随时间；限制滤波滞后，避免高速迎浪时船尾被浪盖住。
      const blend = reset ? 1 : -Math.expm1(-dt * (7 + wave));
      const pitch = clamp(reset ? pitchTarget : pose.pitch + (pitchTarget - pose.pitch) * blend, along - .07, along + .055);
      const roll = clamp(reset ? rollTarget : pose.roll + (rollTarget - pose.roll) * blend, -.23, .23);
      const lift = 2.3 * Math.sin(pitch), bank = Math.abs(Math.sin(roll));
      const deckFloor = Math.max(bow + lift + .15 * bank, stern - lift + .52 * bank) - .22;
      const y = Math.max(deckFloor, (2 * center + bow + stern) / 4 + REST_Y);
      pose = { y, pitch, roll };
    }
    lastTime = time; lastDock = docked; lastX = x; lastZ = z; lastHeading = heading; lastSpeed = speed;
    return pose;
  };
}

// 复用海面材质的 uniform 引用和涌浪函数，片元到水面的距离不随船自身起伏漂移。
export function shadeWetHull(material, uniforms, waveShader, shorePad) {
  material.onBeforeCompile = shader => {
    const { boat, time, wave, waveGuards } = uniforms;
    Object.assign(shader.uniforms, { boat, time, wave, waveGuards });
    shader.vertexShader = 'varying vec3 vHullWorld;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vHullWorld = (modelMatrix * vec4(transformed, 1.)).xyz;
    `);
    shader.fragmentShader = /* glsl */ `
      varying vec3 vHullWorld;
      uniform vec2 boat;
      uniform float time, wave;
      ${waveShader}
    ` + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float seaY = seaSurface(vHullWorld.xz, boat, time, wave).x * offshoreWave(vHullWorld.xz, ${shorePad.toFixed(1)});
      float freeboard = vHullWorld.y - seaY;
      float wet = 1. - smoothstep(.09, .21, freeboard);
      float edge = 1. - smoothstep(.015, .04 + min(.04, fwidth(freeboard) * .35), abs(freeboard - .042));
      diffuseColor.rgb *= mix(vec3(1.), vec3(.39, .49, .56), wet);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.016, .042, .049), edge * .92);
    `).replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, .32, wet);
    `);
  };
}

// 泊位在栈桥外侧，不延长实体桥面占用航道。缆绳只在系泊时挂上，收起后不绘制。
export function addMooring(scene, art) {
  const segments = 5;
  const rope = new THREE.MeshStandardMaterial({ color: '#e4c591', roughness: .94, flatShading: true });
  const lines = new THREE.InstancedMesh(art.box, rope, segments * 2);
  lines.visible = false;
  scene.add(lines);
  let active;
  return ({ docked }) => {
    if (active === docked) return;
    active = docked;
    const island = WORLD.islands.find(i => i.id === docked);
    lines.visible = Boolean(island);
    if (!island) return;
    const { berth, dockBarrier: d } = island;
    lines.position.set(berth.x, 0, berth.z);
    lines.rotation.y = berth.heading;
    lines.updateMatrix();
    const length = Math.hypot(d.bx - d.ax, d.bz - d.az);
    const pose = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0);
    let index = 0;
    // 由栈桥最外侧两根桩至右舷两处实测舷缘。缆绳分开走，留出中轴的舷外机。
    for (const [side, x, y, z] of [[-1, .74, .391, -1.932], [1, .87, .428, -1.104]]) {
      const from = new THREE.Vector3(d.ax, .735, d.az).applyMatrix4(lines.matrix.clone().invert());
      from.x += side * d.halfWidth * .84;
      from.z += length * .92;
      const to = new THREE.Vector3(x, y + REST_Y, z);
      let a = from;
      for (let i = 1; i <= segments; i++) {
        const t = i / segments, b = from.clone().lerp(to, t);
        b.y -= .44 * t * (1 - t);
        pose.position.lerpVectors(a, b, .5);
        pose.quaternion.setFromUnitVectors(up, b.clone().sub(a).normalize());
        pose.scale.set(.085, a.distanceTo(b), .085);
        pose.updateMatrix();
        lines.setMatrixAt(index++, pose.matrix);
        a = b;
      }
    }
    lines.instanceMatrix.needsUpdate = true;
    lines.computeBoundingSphere();
  };
}
