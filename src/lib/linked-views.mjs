// One coordinator per pair. Only registered viewers can drive a peer, and
// exchanging camera deltas keeps each scan's own framing and orientation.
const groups = new WeakMap();

function createPair(section) {
  const toggle = section.querySelector('[data-link-views]');
  const reset = section.querySelector('[data-reset-views]');
  const note = section.querySelector('[data-link-note]');
  const views = new Set();
  let linked = false;
  let applying = false;

  function guarded(action) {
    if (applying) return;
    applying = true;
    try { action(); } finally { applying = false; }
  }

  function setLinked(next) {
    if (linked === next) return;
    linked = next;
    guarded(() => {
      for (const view of views) view.setLinked(next);
    });
    toggle.setAttribute('aria-pressed', String(next));
    note.textContent = next ? 'Turn or zoom either work to move both.' : 'Each work moves independently.';
    section.toggleAttribute('data-linked', next);
  }

  const resetBoth = () => guarded(() => {
    for (const view of views) view.reset();
  });
  toggle.addEventListener('click', () => setLinked(!linked));
  reset.addEventListener('click', resetBoth);

  return {
    register(view, signal) {
      views.add(view);
      toggle.disabled = reset.disabled = views.size !== 2;
      signal.addEventListener('abort', () => {
        setLinked(false);
        views.delete(view);
        toggle.disabled = reset.disabled = true;
      }, { once: true });
    },
    move(source, delta) {
      if (!linked) return;
      guarded(() => {
        for (const view of views) if (view !== source) view.apply(delta);
      });
    },
    reset() { if (linked) resetBoth(); },
  };
}

export function bindLinkedViews({ root, controls, camera, THREE, pause, discardInertia, reset, signal }) {
  const section = root.closest('[data-compare]');
  if (signal.aborted || !section || !section.querySelector('[data-link-views]')) return;
  if (!groups.has(section)) groups.set(section, createPair(section));
  const group = groups.get(section);
  const read = () => [controls.getAzimuthalAngle(), controls.getPolarAngle(), controls.getDistance()];
  const offset = new THREE.Vector3();
  const spherical = new THREE.Spherical();
  let previous;
  const damping = controls.enableDamping;
  const change = () => {
    const [theta, phi, radius] = read();
    const [oldTheta, oldPhi, oldRadius] = previous;
    previous = [theta, phi, radius];
    group.move(view, [theta - oldTheta, phi - oldPhi, radius / oldRadius]);
  };
  const view = {
    reset,
    setLinked(linked) {
      controls.removeEventListener('change', change);
      pause(linked);
      if (linked) {
        discardInertia();
        controls.enableDamping = false;
        previous = read();
        controls.addEventListener('change', change);
      } else controls.enableDamping = damping;
    },
    apply([azimuth, elevation, magnification]) {
      spherical.setFromVector3(offset.copy(camera.position).sub(controls.target));
      spherical.theta += azimuth;
      spherical.phi = THREE.MathUtils.clamp(spherical.phi + elevation, .01, Math.PI - .01);
      spherical.radius = THREE.MathUtils.clamp(spherical.radius * magnification, controls.minDistance, controls.maxDistance);
      camera.position.copy(controls.target).add(offset.setFromSpherical(spherical));
      controls.update(0);
    },
  };
  group.register(view, signal);
  return () => group.reset();
}
