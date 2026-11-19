ARG HOSTED_BASE_IMAGE=livecode-dsh:20261119-prompt
FROM ${HOSTED_BASE_IMAGE} AS patched
USER root
WORKDIR /opt/livecode
COPY patches/h20-hosted-worker-language.patch /tmp/worker.patch
# The newer worker loads its account-editable persona from agent-policy.json.
RUN if [ -f agent-policy.json ]; then git apply --exclude=worker.mjs /tmp/worker.patch; \
    else git apply /tmp/worker.patch; fi && \
    npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund

FROM ${HOSTED_BASE_IMAGE}
COPY --from=patched /opt/livecode/bridge.mjs /opt/livecode/worker.mjs /opt/livecode/package*.json /opt/livecode/
COPY --from=patched /opt/livecode/node_modules/eld /opt/livecode/node_modules/eld
COPY hosted/conversation.mjs /opt/livecode/
