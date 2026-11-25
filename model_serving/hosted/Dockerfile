ARG HOSTED_BASE_IMAGE=livecode-dsh:base
FROM ${HOSTED_BASE_IMAGE} AS builder
USER root
WORKDIR /opt/livecode
COPY model_serving/hosted/bridge-voice-delegation.patch /tmp/bridge-voice-delegation.patch
RUN git apply /tmp/bridge-voice-delegation.patch && node --check bridge.mjs

FROM ${HOSTED_BASE_IMAGE}
COPY --from=builder /opt/livecode/bridge.mjs /opt/livecode/bridge.mjs
COPY harness/core/dist/voice-delegation.js /opt/livecode/voice-delegation.mjs
