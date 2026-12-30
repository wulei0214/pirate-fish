import { BoxGeometry, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshLambertMaterial } from 'three';

export function createSailRig() {
  const group = new Group();
  group.name = 'career-sail-rig';
  group.position.z = 1.04;
  const wood = new MeshLambertMaterial({ color: '#835b40' });
  const cloth = new MeshLambertMaterial({ color: '#fff1cd', side: DoubleSide });

  const mast = new Mesh(new BoxGeometry(.085, 3.65, .085), wood);
  mast.position.y = 2.18;
  const boom = new Mesh(new BoxGeometry(.075, .075, 2.12), wood);
  boom.position.set(0, 1.57, -1.02);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([
    0, 1.61, -.04,
    0, 3.94, -.04,
    0, 1.67, -2.06,
    .23, 2.34, -.79,
  ], 3));
  geometry.setIndex([0, 1, 3, 1, 2, 3, 2, 0, 3]);
  geometry.computeVertexNormals();
  const deployed = new Mesh(geometry, cloth);
  deployed.name = 'career-sail-deployed';

  const furled = new Mesh(new BoxGeometry(.14, .11, 1.88), cloth);
  furled.name = 'career-sail-furled';
  furled.position.set(0, 1.66, -1.03);
  group.add(mast, boom, deployed, furled);

  function setMode(mode) {
    deployed.visible = mode === 'sail' || mode === 'hybrid';
    furled.visible = !deployed.visible;
  }

  setMode('hybrid');
  return { group, setMode };
}
