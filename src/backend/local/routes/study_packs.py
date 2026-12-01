"""Local-only host-file export of private reading snapshots."""

from __future__ import annotations

import asyncio
from threading import Event

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.api.di.container import ApiContainerDep
from backend.core.context import WorkspaceContext
from backend.local.study_pack_exports import StudyPackExportCancelled, StudyPackExportError, StudyPackExporter, StudyPackExportLimit, StudyPackResponse
from backend.video_summary.reading.contracts import ReadingMarkExportRequest, ReadingMarkScopeChanged


router = APIRouter(tags=["local-study-packs"])


@router.post("/api/local/study-packs/reading-marks", response_model=StudyPackResponse)
async def export_reading_study_pack(body: ReadingMarkExportRequest, request: Request, container: ApiContainerDep,
                                    services: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    service = getattr(services, "reading_mark_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="摘录与书签暂不可导出，请稍后重试；原记录仍保留。")
    cancelled = Event()
    operation = None
    try:
        exporter = StudyPackExporter(container.root_dir)
        operation = asyncio.create_task(run_in_threadpool(exporter.export, service, context, body, cancelled=cancelled))
        while not operation.done():
            await asyncio.wait({operation}, timeout=0.05)
            if await request.is_disconnected():
                cancelled.set()
        return await operation
    except asyncio.CancelledError:
        cancelled.set()
        if operation is not None:
            try:
                await asyncio.shield(operation)
            except Exception:
                pass
        raise
    except ReadingMarkScopeChanged as error:
        raise HTTPException(status_code=403, detail={"code": "reading_scope_changed", "message": str(error)}) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail="当前账号没有可导出的课程或学习记录。") from error
    except StudyPackExportLimit as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    except StudyPackExportCancelled as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (StudyPackExportError, OSError, ValueError, KeyError, TypeError) as error:
        raise HTTPException(status_code=409, detail="学习包未能完整保存，未发布不完整文件；原摘录未改动，请重试。") from error
    finally:
        if operation is not None and not operation.done():
            cancelled.set()
            try:
                await asyncio.shield(operation)
            except (Exception, asyncio.CancelledError):
                pass
