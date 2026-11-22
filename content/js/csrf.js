/**
 * csrf.js — CSRF protection helper (global).
 *
 * Mengandalkan window.CSRF_TOKEN yang didefinisikan SEBELUM file ini dimuat:
 *   <script>window.CSRF_TOKEN=<?= json_encode(csrfToken()) ?>;</script>
 *   <script src="content/js/csrf.js?v=..."></script>
 *
 * Cakupan:
 *  1. Patch window.fetch: FormData POST -> append csrf_token; POST lain -> header X-CSRF-Token.
 *  2. jQuery $.ajaxPrefilter: semua request POST -> header X-CSRF-Token
 *     (FormData juga di-append csrf_token).
 *  3. Fallback form submit non-AJAX: form tanpa field csrf_token otomatis
 *     ditambahkan hidden input saat submit (tahan banting untuk form dinamis).
 *
 * Form POST non-AJAX yang statis sebaiknya tetap menyertakan
 * <input type="hidden" name="csrf_token" value="..."> secara eksplisit.
 */
(function () {
    'use strict';

    if (window.__csrfPatched) return;
    window.__csrfPatched = true;

    var TOKEN = window.CSRF_TOKEN || '';

    // ---- 1. Patch window.fetch ----
    if (typeof window.fetch === 'function' && !window.fetch.__csrfPatched) {
        var originalFetch = window.fetch;
        var patchedFetch = function (input, init) {
            init = init || {};
            var method = '';
            if (init && init.method) {
                method = String(init.method);
            } else if (input && typeof input.method === 'string') {
                method = input.method;
            }
            method = method.toUpperCase();

            if (method === 'POST' && TOKEN) {
                if (init.body instanceof FormData) {
                    if (!init.body.has('csrf_token')) {
                        init.body.append('csrf_token', TOKEN);
                    }
                } else {
                    var headers = init.headers;
                    var hasToken = false;
                    if (headers) {
                        if (typeof Headers !== 'undefined' && headers instanceof Headers) {
                            hasToken = headers.has('X-CSRF-Token');
                        } else {
                            for (var key in headers) {
                                if (key.toLowerCase() === 'x-csrf-token') { hasToken = true; break; }
                            }
                        }
                    }
                    if (!hasToken) {
                        if (typeof Headers !== 'undefined' && headers instanceof Headers) {
                            headers.set('X-CSRF-Token', TOKEN);
                        } else {
                            init.headers = Object.assign({}, headers);
                            init.headers['X-CSRF-Token'] = TOKEN;
                        }
                    }
                }
            }
            return originalFetch.call(this, input, init);
        };
        patchedFetch.__csrfPatched = true;
        window.fetch = patchedFetch;
    }

    // ---- 2. Patch jQuery AJAX ----
    var patchJQuery = function () {
        if (!window.jQuery || window.jQuery.__csrfPatched) return;
        window.jQuery.ajaxPrefilter(function (options) {
            var type = (options.type || options.method || 'GET').toUpperCase();
            if (type === 'POST' && TOKEN) {
                if (options.data instanceof FormData) {
                    if (!options.data.has('csrf_token')) {
                        options.data.append('csrf_token', TOKEN);
                    }
                } else {
                    options.headers = options.headers || {};
                    options.headers['X-CSRF-Token'] = TOKEN;
                }
            }
        });
        window.jQuery.__csrfPatched = true;
    };

    if (window.jQuery) {
        patchJQuery();
    } else {
        // jQuery dimuat sinkron sebelum script inline yang POST, sehingga pada
        // DOMContentLoaded jQuery sudah tersedia.
        document.addEventListener('DOMContentLoaded', patchJQuery);
    }

    // ---- 3. Fallback form submit non-AJAX ----
    document.addEventListener('submit', function (e) {
        if (!TOKEN) return;
        var form = e.target;
        if (!form || form.tagName !== 'FORM' || !form.method ||
            String(form.method).toUpperCase() !== 'POST') return;
        if (form.querySelector('input[name="csrf_token"]')) return;
        var input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'csrf_token';
        input.value = TOKEN;
        form.appendChild(input);
    }, true);
})();
