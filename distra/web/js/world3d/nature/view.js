// What the camera sees in this frame. Trees, lawn and street furniture use it to draw only what is in the picture.

export function createView({ core, camera }) {
  const frustum = new THREE.Frustum();
  const now = new THREE.Matrix4();
  const last = new THREE.Matrix4();
  const ball = new THREE.Sphere();
  const view = {
    /** False while the camera stands still: what was worked out for the last frame still holds. */
    moved: true,
    update() {
      camera.updateMatrixWorld();
      now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      view.moved = !now.equals(last);
      last.copy(now);
      frustum.setFromProjectionMatrix(now);
    },
    /** Is a part of the ball in the picture? A headset has two of them, so there the answer is always yes. */
    sees(x, y, z, r) {
      if (core.renderer.xr.isPresenting) return true;
      ball.center.set(x, y, z);
      ball.radius = r;
      return frustum.intersectsSphere(ball);
    },
  };
  return view;
}
