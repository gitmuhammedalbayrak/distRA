"""distRA: Spatial, non-recursive OS kernel and filesystem interface."""

# Defined before the submodule imports so they can read it (no import cycle).
__version__ = "1.3.0"

from .kernel import (
    AuditEntry,
    DistraKernel,
    Grant,
    KernelError,
    Node,
    PermissionDeniedError,
    RoomMessage,
    Session,
)
from .ontology import NodeType, OntologyError, Role

__all__ = [
    "AuditEntry",
    "DistraKernel",
    "Grant",
    "KernelError",
    "Node",
    "NodeType",
    "OntologyError",
    "PermissionDeniedError",
    "Role",
    "RoomMessage",
    "Session",
    "__version__",
]


