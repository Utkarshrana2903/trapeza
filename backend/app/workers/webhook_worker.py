import asyncio
import signal
import time

import httpx
import structlog
from opentelemetry import trace

from app.core.config import settings
from app.core.database import AdminSessionLocal, admin_engine
from app.core.telemetry import configure_logging, setup_telemetry
from app.services.reconciliation_service import run_ledger_reconciliation
from app.services.webhook_service import process_outbox_batch

configure_logging("trapeza-worker")
setup_telemetry("trapeza-worker", sync_engines=[admin_engine.sync_engine])

log = structlog.get_logger("trapeza.worker")
tracer = trace.get_tracer("trapeza.worker")


async def run_worker_loop() -> None:
    stop_event = asyncio.Event()

    def _request_stop() -> None:
        stop_event.set()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _request_stop)
        except NotImplementedError:
            pass

    log.info(
        "trapeza_worker_started",
        poll_interval_seconds=settings.webhook_poll_interval_seconds,
        retry_base_seconds=settings.webhook_retry_base_seconds,
        reconciliation_interval_seconds=settings.reconciliation_interval_seconds,
    )

    last_recon_at = 0.0

    async with httpx.AsyncClient() as http_client:
        while not stop_event.is_set():
            try:
                async with AdminSessionLocal() as db:
                    summary = await process_outbox_batch(
                        db,
                        http_client=http_client,
                        batch_size=25,
                        retry_base_seconds=settings.webhook_retry_base_seconds,
                    )
                    if summary.picked > 0:
                        with tracer.start_as_current_span("worker.outbox_batch") as span:
                            span.set_attribute("outbox.picked", summary.picked)
                            span.set_attribute("outbox.delivered", summary.delivered)
                            span.set_attribute("outbox.retrying", summary.retrying)
                            span.set_attribute("outbox.dead_lettered", summary.dead_lettered)
                            log.info(
                                "webhook_outbox_batch_processed",
                                picked=summary.picked,
                                delivered=summary.delivered,
                                retrying=summary.retrying,
                                dead_lettered=summary.dead_lettered,
                            )

                now_mono = time.monotonic()
                if (now_mono - last_recon_at) >= settings.reconciliation_interval_seconds:
                    with tracer.start_as_current_span("worker.ledger_reconciliation") as span:
                        async with AdminSessionLocal() as db:
                            report = await run_ledger_reconciliation(
                                db, currency=settings.default_currency
                            )
                            span.set_attribute("recon.is_balanced", report.is_balanced)
                            span.set_attribute("recon.merchant_count", report.merchant_count)
                            log.info(
                                "ledger_reconciliation_completed",
                                currency=report.currency,
                                is_balanced=report.is_balanced,
                                total_debits_minor=report.total_debits_minor,
                                total_credits_minor=report.total_credits_minor,
                                unbalanced_entries=report.unbalanced_journal_entries,
                                orphan_entries=report.orphan_journal_entries,
                                merchant_count=report.merchant_count,
                            )
                    last_recon_at = now_mono
            except Exception as exc:
                log.exception("trapeza_worker_iteration_error", error=str(exc))

            try:
                await asyncio.wait_for(
                    stop_event.wait(),
                    timeout=settings.webhook_poll_interval_seconds,
                )
            except TimeoutError:
                pass

    await admin_engine.dispose()
    log.info("trapeza_worker_stopped")


def main() -> None:
    asyncio.run(run_worker_loop())


if __name__ == "__main__":
    main()
