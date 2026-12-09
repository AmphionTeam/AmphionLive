ARG HOSTED_BASE_IMAGE=livecode-dsh:base
# Apply the cadence update to a deployed worker that already supports voice delegation.
FROM ${HOSTED_BASE_IMAGE} AS progress-builder
USER root
WORKDIR /opt/livecode
COPY model_serving/hosted/bridge-progress.patch /tmp/bridge-progress.patch
RUN git apply /tmp/bridge-progress.patch && node --check bridge.mjs

FROM ${HOSTED_BASE_IMAGE} AS hosted-progress
COPY --from=progress-builder /opt/livecode/bridge.mjs /opt/livecode/bridge.mjs

FROM ${HOSTED_BASE_IMAGE} AS context-builder
USER root
WORKDIR /opt/livecode
COPY model_serving/hosted/bridge-voice-delegation.patch /tmp/bridge-voice-delegation.patch
RUN git apply /tmp/bridge-voice-delegation.patch && node --check bridge.mjs

FROM ${HOSTED_BASE_IMAGE}
COPY --from=context-builder /opt/livecode/bridge.mjs /opt/livecode/bridge.mjs
COPY harness/core/dist/voice-delegation.js /opt/livecode/voice-delegation.mjs
