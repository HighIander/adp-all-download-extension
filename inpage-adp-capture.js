(() => {
  "use strict";

  if (window.__adpZipCaptureInstalled) {
    return;
  }
  window.__adpZipCaptureInstalled = true;

  const state = {
    token: null,
    timer: null,
    activeUntil: 0,
    emitted: 0
  };

  const original = {
    fetch: window.fetch,
    xhrOpen: window.XMLHttpRequest && window.XMLHttpRequest.prototype.open,
    xhrSend: window.XMLHttpRequest && window.XMLHttpRequest.prototype.send,
    createObjectURL: window.URL && window.URL.createObjectURL,
    anchorClick: window.HTMLAnchorElement && window.HTMLAnchorElement.prototype.click,
    open: window.open
  };

  function isActive() {
    return Boolean(state.token) && Date.now() < state.activeUntil;
  }

  function normalizeUrl(value) {
    try {
      return new URL(String(value), window.location.href).href;
    } catch (_error) {
      return String(value || "");
    }
  }

  function looksDownloadLikeUrl(url) {
    const value = String(url || "").toLowerCase();
    return /download|document|doc|payslip|paystatement|pay-statement|statement|pdf|print|archive|attachment|dokument|abrechnung|bescheinigung/.test(value);
  }

  function looksLikeDocumentResponse(contentType, contentDisposition, url) {
    const type = String(contentType || "").toLowerCase();
    const disposition = String(contentDisposition || "").toLowerCase();
    return (
      type.includes("application/pdf") ||
      type.includes("application/octet-stream") ||
      type.includes("application/zip") ||
      type.includes("application/vnd") ||
      disposition.includes("attachment") ||
      disposition.includes("filename=") ||
      looksDownloadLikeUrl(url)
    );
  }

  function emit(payload, transfers) {
    if (!isActive()) {
      return;
    }
    state.emitted += 1;
    const message = {
      channel: "adp-zip-capture",
      token: state.token,
      emitted: state.emitted,
      ...payload
    };
    try {
      if (transfers && transfers.length > 0) {
        window.postMessage(message, "*", transfers);
      } else {
        window.postMessage(message, "*");
      }
    } catch (_error) {
      try {
        window.postMessage({
          channel: "adp-zip-capture",
          token: state.token,
          kind: "error",
          message: "Capture konnte Daten nicht an das Content-Script übertragen."
        }, "*");
      } catch (__error) {
        // There is no useful recovery path here.
      }
    }
  }

  function emitUrl(url, source, filename) {
    if (!url) {
      return;
    }
    emit({
      kind: "url",
      url: normalizeUrl(url),
      source,
      filename: filename || ""
    });
  }

  async function emitBlob(blob, source, filename) {
    if (!(blob instanceof Blob) || blob.size === 0) {
      return;
    }
    try {
      const arrayBuffer = await blob.arrayBuffer();
      emit({
        kind: "blob",
        source,
        filename: filename || "",
        contentType: blob.type || "application/octet-stream",
        size: blob.size,
        arrayBuffer
      }, [arrayBuffer]);
    } catch (error) {
      emit({
        kind: "error",
        source,
        message: `Blob konnte nicht gelesen werden: ${error && error.message ? error.message : error}`
      });
    }
  }

  window.addEventListener("adpZipStartCapture", (event) => {
    const detail = event.detail || {};
    state.token = String(detail.token || "");
    state.emitted = 0;
    state.activeUntil = Date.now() + Number(detail.timeoutMs || 10000);
    if (state.timer) {
      clearTimeout(state.timer);
    }
    state.timer = setTimeout(() => {
      if (state.token === String(detail.token || "")) {
        state.token = null;
      }
    }, Number(detail.timeoutMs || 10000) + 500);
    emit({ kind: "ready", source: "capture-bridge" });
  });

  window.addEventListener("adpZipStopCapture", (event) => {
    const detail = event.detail || {};
    if (!detail.token || String(detail.token) === state.token) {
      state.token = null;
      state.activeUntil = 0;
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
    }
  });

  if (typeof original.fetch === "function") {
    window.fetch = async function patchedFetch(...args) {
      const response = await original.fetch.apply(this, args);
      if (isActive()) {
        try {
          const requestUrl = args[0] && args[0].url ? args[0].url : args[0];
          const url = normalizeUrl(requestUrl || response.url || "");
          const contentType = response.headers ? response.headers.get("content-type") : "";
          const contentDisposition = response.headers ? response.headers.get("content-disposition") : "";
          if (looksLikeDocumentResponse(contentType, contentDisposition, url)) {
            response.clone().arrayBuffer()
              .then((arrayBuffer) => {
                if (arrayBuffer && arrayBuffer.byteLength > 0) {
                  emit({
                    kind: "blob",
                    source: "fetch",
                    url,
                    filename: contentDisposition || "",
                    contentType: contentType || "application/octet-stream",
                    size: arrayBuffer.byteLength,
                    arrayBuffer
                  }, [arrayBuffer]);
                } else {
                  emitUrl(url, "fetch-url", contentDisposition || "");
                }
              })
              .catch(() => emitUrl(url, "fetch-url", contentDisposition || ""));
          } else if (looksDownloadLikeUrl(url)) {
            emitUrl(url, "fetch-url", contentDisposition || "");
          }
        } catch (_error) {
          // Network capture is best-effort; the original page request must not be disturbed.
        }
      }
      return response;
    };
  }

  if (original.createObjectURL) {
    window.URL.createObjectURL = function patchedCreateObjectURL(object) {
      const objectUrl = original.createObjectURL.call(this, object);
      if (isActive() && object instanceof Blob) {
        emitBlob(object, "createObjectURL", "");
      }
      return objectUrl;
    };
  }

  if (original.open) {
    window.open = function patchedOpen(url, target, features) {
      if (isActive() && url) {
        emitUrl(url, "window.open", "");
        return null;
      }
      return original.open.call(this, url, target, features);
    };
  }

  if (original.anchorClick) {
    window.HTMLAnchorElement.prototype.click = function patchedAnchorClick() {
      if (isActive()) {
        const href = this.href || this.getAttribute("href") || "";
        const downloadName = this.getAttribute("download") || "";
        if (href && (downloadName || href.startsWith("blob:") || looksDownloadLikeUrl(href))) {
          emitUrl(href, "anchor.click", downloadName);
          if (downloadName || href.startsWith("blob:")) {
            return undefined;
          }
        }
      }
      return original.anchorClick.call(this);
    };
  }

  if (window.XMLHttpRequest && original.xhrOpen && original.xhrSend) {
    window.XMLHttpRequest.prototype.open = function patchedXhrOpen(method, url, ...rest) {
      this.__adpZipCaptureUrl = normalizeUrl(url || "");
      this.__adpZipCaptureMethod = method || "GET";
      return original.xhrOpen.call(this, method, url, ...rest);
    };

    window.XMLHttpRequest.prototype.send = function patchedXhrSend(...args) {
      try {
        this.addEventListener("load", () => {
          if (!isActive()) {
            return;
          }
          const url = normalizeUrl(this.responseURL || this.__adpZipCaptureUrl || "");
          const contentType = this.getResponseHeader ? this.getResponseHeader("content-type") : "";
          const contentDisposition = this.getResponseHeader ? this.getResponseHeader("content-disposition") : "";
          if (!looksLikeDocumentResponse(contentType, contentDisposition, url)) {
            if (looksDownloadLikeUrl(url)) {
              emitUrl(url, "xhr-url", contentDisposition || "");
            }
            return;
          }

          const response = this.response;
          if (response instanceof Blob) {
            emitBlob(response, "xhr-blob", contentDisposition || "");
            return;
          }
          if (response instanceof ArrayBuffer && response.byteLength > 0) {
            emit({
              kind: "blob",
              source: "xhr-arraybuffer",
              url,
              filename: contentDisposition || "",
              contentType: contentType || "application/octet-stream",
              size: response.byteLength,
              arrayBuffer: response
            }, [response]);
            return;
          }
          emitUrl(url, "xhr-url", contentDisposition || "");
        });
      } catch (_error) {
        // Keep the page request intact even if capture setup fails.
      }
      return original.xhrSend.apply(this, args);
    };
  }
})();
