// Owns cancellation and teardown for the currently initializing or active 3D scene.
export function createSceneLifecycle(onStop = () => {}) {
  let generation = 0;
  let cleanup = null;

  function runCleanup() {
    const previous = cleanup;
    cleanup = null;
    if (previous) previous();
  }

  return {
    begin() {
      generation += 1;
      runCleanup();
      return generation;
    },
    isCurrent(token) {
      return token === generation;
    },
    setCleanup(token, callback) {
      if (token !== generation) {
        callback();
        return false;
      }
      runCleanup();
      cleanup = callback;
      return true;
    },
    stop() {
      generation += 1;
      runCleanup();
      onStop();
    }
  };
}
