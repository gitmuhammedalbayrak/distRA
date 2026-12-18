// Normalize persisted camera controls before a scene is created.
export function createCameraState(savedView = {}, firstBuilding = null) {
  return {
    camMode: savedView.camMode || "fps",
    activeTopFloor: savedView.activeTopFloor || 0,
    wallViewMode: savedView.wallViewMode || "cutaway",
    hideRoof: savedView.hideRoof !== undefined ? savedView.hideRoof : true,
    topdownZoom: savedView.topdownZoom || 22,
    topdownTarget: savedView.topdownTarget
      ? { x: savedView.topdownTarget.x, z: savedView.topdownTarget.z }
      : { x: firstBuilding ? firstBuilding.bx : 0, z: firstBuilding ? firstBuilding.bz : 0 },
  };
}
