"""Local API application factory."""

from __future__ import annotations

from contextlib import asynccontextmanager
import logging
from pathlib import Path
from backend.api.common.app import lifespan as core_lifespan

from backend.api.common.app import create_app as create_common_app
from backend.api.di.bootstrap import ApiContainer
from backend.api.http.static_assets import mount_frontend_dist
from backend.local.routes.backup import router as backup_router
from backend.local.routes.cookie_login import router as cookie_login_router
from backend.local.routes.chaoxing import router as chaoxing_router
from backend.local.routes.local_import import router as local_import_router
from backend.local.routes.legacy_migration import router as legacy_migration_router
from backend.local.routes.settings import router as settings_router
from backend.local.routes.storage import router as storage_router
from backend.local.routes.study_packs import router as study_packs_router
from backend.mcp.video_series_server import install_mcp_http_endpoint


LOGGER = logging.getLogger(__name__)


def create_app(container: ApiContainer, *, frontend_root: Path | None = None):
    """Build the Local application with Local-only routes and MCP endpoint."""

    @asynccontextmanager
    async def local_lifespan(app):
        attempted_workers = []
        original_error = None
        try:
            async with core_lifespan(app):
                try:
                    for name, worker in (("job", container.job_worker), ("outbox", container.outbox_worker)):
                        attempted_workers.append((name, worker))
                        worker.start()
                    yield
                except BaseException as error:
                    original_error = error
                    raise
                finally:
                    cleanup_error = None
                    for name, worker in reversed(attempted_workers):
                        try:
                            worker.stop()
                        except BaseException as error:
                            cleanup_error = cleanup_error or error
                            LOGGER.exception("Unable to stop local background worker", extra={"worker_kind": name})
                    if cleanup_error is not None and original_error is None:
                        original_error = cleanup_error
                        raise cleanup_error
        except BaseException as error:
            if original_error is not None and error is not original_error:
                LOGGER.exception("Local core cleanup failed after an earlier lifecycle error")
                raise original_error from None
            raise

    application = create_common_app(container)
    application.router.lifespan_context = local_lifespan
    application.include_router(settings_router)
    application.include_router(storage_router)
    application.include_router(backup_router)
    application.include_router(study_packs_router)
    application.include_router(cookie_login_router)
    application.include_router(local_import_router)
    application.include_router(legacy_migration_router)
    application.include_router(chaoxing_router)
    install_mcp_http_endpoint(application)
    root_dir = frontend_root if frontend_root is not None else getattr(container, "root_dir", None)
    if root_dir is not None:
        mount_frontend_dist(application, root_dir)
    return application
