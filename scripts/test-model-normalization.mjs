import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyModelTransform, normalizeModel } from '../public/model-render-utils.js';

function fixture() {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.ConeGeometry(1, 3, 16));
  mesh.rotation.z = 0.55;
  mesh.position.set(2, 3, -1);
  root.add(mesh);
  root.rotation.set(0.3, 0.4, 0.15);
  return root;
}

function verifyContact(model) {
  const { box } = normalizeModel(THREE, model);
  model.updateMatrixWorld(true);
  const actual = new THREE.Box3().setFromObject(model, true);
  assert(actual.min.distanceTo(box.min) < 1e-7, 'Floor must match the actual lowest vertex');
  assert(actual.max.distanceTo(box.max) < 1e-7);
  assert(actual.getCenter(new THREE.Vector3()).length() < 1e-7, 'Model must be centered');
  assert(Math.abs(Math.max(...actual.getSize(new THREE.Vector3()).toArray()) - 1) < 1e-7);
  const turntable = new THREE.Group();
  turntable.add(model);
  turntable.rotation.y = 1.234;
  turntable.updateMatrixWorld(true);
  assert(Math.abs(new THREE.Box3().setFromObject(turntable, true).min.y - actual.min.y) < 1e-7);
}

// Cached local bounding boxes include empty corners below a rotated cone.
const rotated = fixture();
const cached = new THREE.Box3().setFromObject(rotated);
const vertices = new THREE.Box3().setFromObject(rotated, true);
assert(vertices.min.y - cached.min.y > 0.02);
verifyContact(rotated);

const scaled = fixture();
scaled.scale.set(2, 3, 4);
verifyContact(scaled);
assert(Math.abs(scaled.scale.y / scaled.scale.x - 1.5) < 1e-7);
assert(Math.abs(scaled.scale.z / scaled.scale.x - 2) < 1e-7);

// A sibling skeleton can follow its mesh in the scene hierarchy. Refresh all
// world and bind matrices before measuring vertices after scale/position edits.
const root = new THREE.Group();
const geometry = new THREE.BoxGeometry(0.3, 0.6, 0.2);
const count = geometry.getAttribute('position').count;
geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
const weights = new Float32Array(count * 4);
for (let i = 0; i < count; i++) weights[i * 4] = 1;
geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
const bone = new THREE.Bone();
root.add(mesh, bone);
root.updateMatrixWorld(true);
mesh.bind(new THREE.Skeleton([bone]));
bone.rotation.x = 0.4;
root.rotation.set(0.3, 0.2, -0.1);
verifyContact(root);
console.log('Model normalization: rotated geometry, authored scale, articulated geometry, and turntable contact passed.');

// A reviewed disconnected speck under a scan must not support the turntable.
// Keep an ordinary copy of the exact same geometry for the negative cases.
function noisyScan(indexed, connected = false) {
  const geometry = new THREE.BoxGeometry(2, 2, 2, 10, 10, 10).toNonIndexed();
  const original = geometry.attributes.position.array;
  const vertices = original.length / 3 + 3;
  const positions = [...original, 0, -1.5, 0, .001, -1.5, 0, 0, -1.5, .001];
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (indexed) {
    const indices = Array.from({ length: vertices }, (_, i) => i);
    if (connected) indices.push(0, 1, vertices - 1);
    geometry.setIndex(indices);
  }
  return { geometry, review: { vertices: [vertices + 10, vertices], excluded: 3, threshold: .1 } };
}

for (const indexed of [true, false]) {
  const { geometry, review } = noisyScan(indexed);
  for (const scanFloor of [undefined, { ...review, vertices: [99] }, { ...review, excluded: 4 }, { ...review, threshold: .9 }]) {
    const copy = new THREE.Mesh(geometry);
    applyModelTransform(THREE, copy, { upAxis: 'y', scanFloor });
    assert.equal(copy.geometry, geometry);
    assert.equal(new THREE.Box3().setFromObject(copy, true).min.y, -1.5);
  }
  const display = new THREE.Mesh(geometry);
  applyModelTransform(THREE, display, JSON.stringify({ upAxis: 'y', scanFloor: review }));
  assert.notEqual(display.geometry, geometry);
  assert.equal(new THREE.Box3().setFromObject(display, true).min.y, -1);
  assert.equal(geometry.attributes.position.getY(review.vertices[1] - 1), -1.5);
  verifyContact(display);
}
const connected = noisyScan(true, true);
const attached = new THREE.Mesh(connected.geometry);
applyModelTransform(THREE, attached, { upAxis: 'y', scanFloor: connected.review });
assert.equal(attached.geometry, connected.geometry, 'A triangle crossing the cutoff prevents any exclusion.');
console.log('Reviewed scan noise, shared geometry, alternate meshes and connected feet passed.');

const marked = new THREE.Group();
const body = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2, 30, 30, 30));
const marker = new THREE.Mesh(new THREE.BoxGeometry(1, .01, .05));
marker.position.set(0, -1.3, 1.4);
marker.scale.set(1, .5, 1);
marked.add(body, marker);
const markerReview = {
  vertices: [body.geometry.attributes.position.count + marker.geometry.attributes.position.count],
  excluded: marker.geometry.attributes.position.count,
  threshold: .08, markers: true,
};
applyModelTransform(THREE, marked, { upAxis: 'y', scanFloor: markerReview });
const markerBounds = new THREE.Box3().setFromObject(marker, true);
assert(Math.abs(markerBounds.min.y + 1) < 1e-6);
assert(Math.abs(markerBounds.max.y - markerBounds.min.y - .005) < 1e-6);
assert.equal(markerBounds.getCenter(new THREE.Vector3()).z, 1.4);
verifyContact(marked);
