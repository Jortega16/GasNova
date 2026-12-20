"""Process-wide pump locks shared by clients addressing the same controller."""
from contextlib import contextmanager, ExitStack
from functools import wraps
import threading

_guard = threading.Lock()
_locks = {}

@contextmanager
def pump_locks(client, pumps):
    endpoint = (str(getattr(client, "host", id(client))).lower(),
                getattr(client, "port", None), getattr(client, "https", False))
    with _guard:
        locks = [_locks.setdefault((endpoint, pump), threading.RLock())
                 for pump in sorted(set(pumps))]
    with ExitStack() as stack:
        for lock in locks:
            stack.enter_context(lock)
        yield

def coordinated(method):
    @wraps(method)
    def wrapped(self, pump_id, *args, **kwargs):
        with pump_locks(self._client, [pump_id]):
            return method(self, pump_id, *args, **kwargs)
    return wrapped
