"""Read-only fleet metadata. Never exports credentials, prompts or conversation data."""
import time
from datetime import datetime, timezone


def snapshot(gateway):
    registry = gateway.registry
    now = registry.clock() if registry else time.monotonic()
    workers = []
    for worker in gateway.workers:
        entry = registry.entries.get(worker.name) if registry else None
        alive = entry['expires'] > now if entry else None
        draining = bool(entry and entry['draining'])
        ready = worker.ready is True
        state = ('expired' if alive is False else 'draining' if draining else
                 'ready' if ready else 'unknown' if worker.ready is None else 'unhealthy')
        health = getattr(worker, 'health_status', None)
        checked = getattr(worker, 'health_checked', False)
        capacity = worker.effective_capacity(gateway.status_max_age)
        load = worker.load(gateway.status_max_age)
        workers.append(dict(name=worker.name, url=worker.url, kind=worker.kind, state=state,
            heartbeat_alive=alive,
            heartbeat_age_seconds=max(0, now - (entry['expires'] - registry.ttl)) if entry else None,
            capacity=capacity, active_sessions=worker.active,
            available_sessions=max(0, capacity - load) if state == 'ready' else 0,
            harness=dict(enabled=bool(getattr(worker, 'harness', False)),
                         reachable=bool(health) if checked and alive is not False else None),
            model=dict(ready=health == 200 if health and alive is not False else None,
                       name=worker.reported_model,
                       health_checked_age_seconds=max(0, now - worker.ready_at) if checked else None),
            registered=entry is not None))
    if registry:
        for item in registry.retired.values():
            workers.append(dict(name=item['name'], url=item['url'], kind=item['kind'], state='expired',
                heartbeat_alive=False, heartbeat_age_seconds=max(0, now - (item['expired_at'] - registry.ttl)),
                capacity=item['capacity'], active_sessions=0, available_sessions=0,
                harness=dict(enabled=item['harness'], reachable=None),
                model=dict(ready=None, name=None), registered=False))
    counts = {key: sum(w['state'] == key for w in workers)
              for key in ('ready', 'unhealthy', 'unknown', 'draining', 'expired')}
    counts.update(known=len(workers), registered=sum(w['registered'] for w in workers),
        online=sum(w['heartbeat_alive'] is True for w in workers),
        harnesses=sum(w['harness']['enabled'] for w in workers),
        model_ready=sum(w['model']['ready'] is True for w in workers))
    return dict(observed_at=datetime.now(timezone.utc).isoformat(),
        gateway=dict(uptime_seconds=max(0, time.time() - gateway.started),
                     physical_connections=sum(not link.task.done() for link in gateway.transport.links.values())),
        counts=counts, capacity=sum(w['capacity'] for w in workers if w['state'] == 'ready'),
        active_sessions=len(gateway.sessions), queued_sessions=len(gateway.queue),
        available_sessions=sum(w['available_sessions'] for w in workers), workers=workers)
