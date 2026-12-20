/**
 * SrtAss - editor-core.js
 * Kumpulan fungsi JavaScript yang 100% identik antara display.php dan display-batch.php.
 * Dipindah apa adanya (refactor murni, tanpa perubahan perilaku) dari blok inline JS
 * kedua halaman. Semua fungsi di sini GLOBAL (top-level) sehingga pemanggil di inline
 * "glue" tiap halaman, handler onclick di markup, maupun antar fungsi tetap bekerja.
 *
 * State frame-tracking (fpsEstimate, ptsOffset, epochPts, dll.) jadi satu sumber di sini;
 * deklarasi duplikatnya dihapus dari kedua halaman.
 *
 * Yang TIDAK dipindah (tetap inline di halaman, karena berbeda antar halaman):
 *  - selectSubtitle/prevSubtitle/nextSubtitle/goToSubtitle/editSubtitle/highlightCurrentSubtitle:
 *    single pakai selectedSubtitle = index; batch pakai {file,index} + selector data-file
 *  - restoreState/undo-stack glue, refreshSubtitleList vs refreshBatchSubtitleList:
 *    endpoint & sumber data berbeda (subtitleData vs batchFiles[currentFileIndex].subtitles)
 *  - delete/merge/batch-format/reorder family: endpoint *-batch.php + parameter file_index
 *  - timing/statistics/readability/version-history RESTORE: sumber data & file_index
 *  - closeModal (batch menyimpan posisi tab unknownWords), toggleFullscreen (videoPanel)
 *  - updateAegisubInfo, renderTimelineBlocks, seekFromEvent, updateVideoSubtitleOverlay:
 *    sumber data halaman. Copy pendek assToHtml di dalam $(document).ready tetap inline:
 *    ia men-shadow versi global dan melakukan delegasi window.assToHtml -> versi lengkap
 *    (perilaku identik dengan sebelum refactor, hanya memindah target delegasi).
 *  - keyboard shortcuts, video events, upload drag-drop, dictionary handlers: glue halaman
 *
 * Catatan: resizeVideoPanel membaca/menulis state isVideoLarge yang tetap dideklarasikan
 * di tiap halaman (global) - tidak ada duplikasi logika.
 */
        // === Info frame ala Aegisub: timestamp frame, nomor frame, offset ke baris aktif ===
        // === Info frame ala Aegisub: timestamp frame, nomor frame, offset ke baris aktif ===
        // Model CFR (constant frame rate) seperti timecode Aegisub:
        // frame ke-n menempati rentang waktu [n/fps, (n+1)/fps)
        let fpsEstimate = null;
        let ptsOffset = 0;          // K: PTS index frame file pertama = round(epochPts * fps)
        let epochPts = null;        // PTS frame pertama stream (probe seek ke ~0); null = belum diukur
        let fpsRates = [];          // sampel instantaneous fps dari playback berurutan
        let lastFrameTime = null;   // mediaTime sampel terakhir untuk deteksi frame berurutan
        let frameTrackingStarted = false;
        function snapFps(f) {
            // Rekali ke nilai fps standar agar presisi ms frameTime sama dengan Aegisub
            const std = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 90, 100, 120];
            for (let i = 0; i < std.length; i++) {
                if (Math.abs(f - std[i]) < 0.02) return std[i];
            }
            if (Math.abs(f - Math.round(f)) < 0.01) return Math.round(f);
            return f;
        }
        function startFrameTracking() {
            if (frameTrackingStarted || !videoPlayer || !videoPlayer.requestVideoFrameCallback) return;
            frameTrackingStarted = true;
            const onFrame = function(now, metadata) {
                const t = metadata.mediaTime;
                if (lastFrameTime !== null) {
                    const dt = t - lastFrameTime;
                    // Hanya frame berurutan normal saat playback (bukan efek seek) yang dikalibrasi
                    if (dt > 0 && dt < 0.2) {
                        fpsRates.push(1 / dt);
                        if (fpsRates.length > 240) fpsRates.shift();
                        if (fpsRates.length >= 5) {
                            const sorted = fpsRates.slice().sort(function(a, b) { return a - b; });
                            fpsEstimate = snapFps(sorted[Math.floor(sorted.length / 2)]);
                        }
                    }
                }
                lastFrameTime = t;
                videoPlayer.requestVideoFrameCallback(onFrame);
            };
            videoPlayer.requestVideoFrameCallback(onFrame);
        }
        function resetFrameTracking() {
            fpsEstimate = null;
            ptsOffset = 0;
            epochPts = null;
            fpsRates = [];
            lastFrameTime = null;
            frameTrackingStarted = false;
            calibratingFps = false;          // video baru: flag kalibrasi tidak boleh terbawa dari video lama
            calibrationGeneration++;         // batalkan probe lama agar tidak menimpa hasil kalibrasi baru
            pendingCalibratedSeek = null;    // target video lama tidak relevan lagi
        }
        function frameInfoAt(t) {
            if (!fpsEstimate || fpsEstimate <= 0) return null;
            // Browser memakai sumbu PTS asli file: currentTime t menampilkan frame file
            // dengan PTS index floor(t*fps). Frame Aegisub f = frame file f = PTS (f+K)/fps,
            // jadi frame Aegisub yang tampil = floor(t*fps) - K.
            // Label waktu frame ala Aegisub TimeAtFrame CFR: round(f*1000/fps) ms
            const frame = Math.max(0, Math.floor(t * fpsEstimate) - ptsOffset);
            const timeMs = Math.round(frame * 1000 / fpsEstimate);
            return { frame: frame, frameTime: timeMs / 1000 };
        }
        // Semantik FrameAtTime Aegisub (libaegisub/common/vfr.cpp):
        // START = frame pertama yang mulai pada/atau setelah waktu (ceil)
        // EXACT = frame yang berisi waktu ts (ceil((T+1)*fps/1000) - 1)
        function aegFrameStart(ms) { return Math.ceil(ms * fpsEstimate / 1000); }
        function aegFrameExact(ms) { return Math.ceil((ms + 1) * fpsEstimate / 1000) - 1; }
        // Seek agar browser menampilkan frame Aegisub f (= frame file f, PTS (f+K)/fps):
        // browser menampilkan PTS index floor(t*fps), jadi seek ke (K+f+0.4)/fps.
        // 0.4 (bukan 0.5) agar target aman di dalam window frame f, jauh dari batas
        // rounding X.5 yang terbukti ambigu di Chrome.
        function aegSeekTime(f) { return (ptsOffset + f + 0.4) / fpsEstimate; }
        // Kuantisasi seek ke frame terdekat ala Aegisub; fallback raw jika belum terkalibrasi
        function aegQuantize(time, mode) {
            if (!fpsEstimate || fpsEstimate <= 0) return time;
            return aegSeekTime(mode === 'exact' ? aegFrameExact(time * 1000) : aegFrameStart(time * 1000));
        }
        // === Kalibrasi fps + offset PTS TANPA play ===
        // rVFC fire saat seek meski paused (callback didaftar sebelum seek).
        // Fakta terbukti (PSNR piksel) di video user:
        //  - Browser memakai sumbu PTS asli file: frame yang TAMPIL pada currentTime t
        //    = frame file dengan PTS index floor(t*fps); di awal stream clamp ke frame
        //    pertama yang ada (PTS index K).
        //  - Frame Aegisub f = frame file f = PTS index (f+K). Jadi:
        //    frame Aegisub yang tampil di t = floor(t*fps) - K.
        //  - epochPts = PTS frame pertama stream = mediaTime hasil seek ke ~0
        //    (TERBUKTI: 0.000001 -> 0.064516). K = round(epochPts * fps).
        let calibratingFps = false;
        let calibrationGeneration = 0;    // token generasi: callback probe basi tidak boleh menulis hasil
        let pendingCalibratedSeek = null; // target seek user terbaru saat kalibrasi masih berjalan
        function computePtsOffset() {
            // K dari epochPts; epochPts tidak bergantung fps (mediaTime frame pertama)
            if (epochPts === null || !fpsEstimate || fpsEstimate <= 0) return 0;
            return Math.max(0, Math.round(epochPts * fpsEstimate));
        }
        function fpsFromProbes(ts, ms) {
            const cands = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60];
            for (let i = 10; i <= 240; i++) cands.push(i);
            cands.sort(function(a, b) { return a - b; });
            for (let c = 0; c < cands.length; c++) {
                const F = cands[c];
                let ok = true;
                for (let i = 0; i < ts.length && ok; i++) {
                    const g = Math.round(ms[i] * F);          // PTS index frame yang disajikan
                    // Harus tepat di grid F (toleransi 0.05 frame) ...
                    if (Math.abs(g / F - ms[i]) * F > 0.05) { ok = false; break; }
                    // ... DAN sama dengan PTS index yang diminta: floor(t*F)
                    if (Math.abs(g - Math.floor(ts[i] * F + 1e-6)) > 0) { ok = false; break; }
                }
                if (ok) return F;
            }
            return null;
        }
        function applyCalibratedSeek(time, mode) {
            videoPlayer.currentTime = aegQuantize(time, mode);
            currentTime = videoPlayer.currentTime;
            updateSlider();
            updateTimeDisplay();
        }
        function calibrateFpsViaSeek(targetTime, mode, then) {
            const v = videoPlayer;
            if (calibratingFps) {
                // Kalibrasi masih berjalan: simpan target terbaru user; finish() yang
                // akan menerapkannya (jangan seek raw sekarang, agar tidak ditembus
                // lalu ditimpa target lama oleh finish kalibrasi yang berjalan)
                pendingCalibratedSeek = { time: targetTime, mode: mode, then: then };
                return;
            }
            if (!v || !v.requestVideoFrameCallback ||
                !isFinite(v.duration) || v.duration <= 0 || v.readyState < 1) {
                applyCalibratedSeek(targetTime, mode);
                if (then) then();
                return;
            }
            calibratingFps = true;
            const myGen = ++calibrationGeneration; // token: callback basi tidak boleh menulis hasil
            const el = document.getElementById('aegisubInfo');
            if (el) el.textContent = 'Frame: kalibrasi fps (sekali saja, tanpa play)...';
            const d = v.duration;
            // Probe 0 = epoch: seek ke ~0 membaca PTS frame pertama stream (epochPts),
            // dasar perhitungan K. Probe 1-3 mengukur grid fps di posisi jauh dari awal.
            const probes = [0.000001, d * 0.12 + 0.513, d * 0.5 + 0.513, d * 0.85 + 0.513].map(function(t) {
                return Math.min(t, d - 0.2);
            });
            const ts = [], ms = [];
            let idx = 0;
            const finish = function() {
                if (myGen !== calibrationGeneration) return; // probe basi: video baru/kalibrasi baru
                // Probe 0 (epoch) dipakai utk epochPts, sisanya utk deteksi fps
                if (ms.length) epochPts = ms[0];
                const tsFps = ts.slice(1), msFps = ms.slice(1);
                const F = msFps.length ? fpsFromProbes(tsFps, msFps) : null;
                calibratingFps = false;
                if (F) {
                    fpsEstimate = snapFps(F);
                    ptsOffset = computePtsOffset();
                    fpsRates = [];
                    lastFrameTime = null;
                }
                // Terapkan target user terbaru (bisa berubah saat kalibrasi berjalan)
                const tgt = pendingCalibratedSeek || { time: targetTime, mode: mode, then: then };
                pendingCalibratedSeek = null;
                applyCalibratedSeek(tgt.time, tgt.mode);
                if (tgt.then) tgt.then();
                updateTimeDisplay();
            };
            const nextProbe = function() {
                if (myGen !== calibrationGeneration) return;
                if (idx >= probes.length) { finish(); return; }
                const t = probes[idx++];
                let done = false;
                const to = setTimeout(function() {
                    if (!done && myGen === calibrationGeneration) { done = true; nextProbe(); }
                }, 1500);
                v.requestVideoFrameCallback(function(now, md) {
                    if (done || myGen !== calibrationGeneration) return;
                    done = true;
                    clearTimeout(to);
                    ts.push(t); ms.push(md.mediaTime);
                    nextProbe();
                });
                v.currentTime = t;
            };
            // Basahkan satu siklus presentasi dulu agar sampel probe pertama tidak
            // memakan frame sisa seek terakhir user
            const bootTo = setTimeout(function() { bootDone(); }, 800);
            let booted = false;
            const bootDone = function() {
                if (booted || myGen !== calibrationGeneration) return;
                booted = true;
                clearTimeout(bootTo);
                nextProbe();
            };
            v.requestVideoFrameCallback(function() { bootDone(); });
        }
        function formatFrameTime(seconds) {
            // Format ala Aegisub: 0:00:31.548 (jam tanpa leading zero, pemisah titik)
            const totalMs = Math.max(0, Math.round(seconds * 1000));
            const h = Math.floor(totalMs / 3600000);
            const m = Math.floor((totalMs % 3600000) / 60000);
            const s = Math.floor((totalMs % 60000) / 1000);
            const ms = totalMs % 1000;
            return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
        }

        function escapeHtml(text) {
            return $('<div>').text(text).html();
        }

            function convertToVTTTime(timeStr) {
                // Convert SRT/ASS time to VTT time (00:00:00.000)
                return timeStr.replace(',', '.');
            }

        function togglePlay() {
            if (!videoPlayer) return;
            isPlaying ? videoPlayer.pause() : videoPlayer.play();
        }
        
        function updatePlayButton() {
            $('#playBtn i').attr('class', isPlaying ? 'fas fa-pause' : 'fas fa-play');
        }
        
        function skipBackward() {
            if (videoPlayer) videoPlayer.currentTime = Math.max(0, currentTime - 5);
        }
        
        function skipForward() {
            if (videoPlayer) videoPlayer.currentTime = Math.min(duration, currentTime + 5);
        }

        function updateTimeDisplay() {
            $('#currentTime').text(formatTime(currentTime));
            $('#totalTime').text(formatTime(duration));
            updateAegisubInfo();
        }
        
        function formatTime(seconds) {
            if (isNaN(seconds) || !isFinite(seconds)) return '00:00:00,000';
            // Bulatkan total ms dulu supaya bebas dari floating-point error
            // (mis. 24.258 tersimpan sebagai 24.257999... -> floor memberi 257, bukan 258)
            const totalMs = Math.max(0, Math.round(seconds * 1000));
            const h = Math.floor(totalMs / 3600000);
            const m = Math.floor((totalMs % 3600000) / 60000);
            const s = Math.floor((totalMs % 60000) / 1000);
            const ms = totalMs % 1000;
            return [h, m, s].map(v => v.toString().padStart(2, '0')).join(':') + ',' + String(ms).padStart(3, '0');
        }
        
        function parseTimestamp(ts) {
            const parts = ts.replace(',', '.').split(':');
            if (parts.length !== 3) return 0;
            return parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseFloat(parts[2]);
        }
        
        function updateSlider() {
            if (duration > 0) {
                const progress = (currentTime / duration) * 100;
                $('#timelineSlider').val(progress);
                $('#timelineProgress').css('width', progress + '%');
            }
        }

        // Konversi tag i/b/u/s secara STATEFUL (semantik ASS: tag berlaku sampai
        // akhir baris). Tag tidak tertutup seperti "{\i1}teks..." tetap dianggap
        // italic sampai akhir, bukan dibuang.
        function assStatefulTags(text) {
            var openMap = { i: '<i>', b: '<b>', u: '<u>', s: '<s>' };
            var closeMap = { i: '</i>', b: '</b>', u: '</u>', s: '</s>' };
            var open = [];
            var parts = String(text).split(/(\{\\[^}]*\})/);
            var out = '';
            for (var k = 0; k < parts.length; k++) {
                var tok = parts[k];
                if (!tok) continue;
                if (/^\{\\[^}]*\}$/.test(tok)) {
                    // Hanya tag \\i, \\b, \\u, \\s dengan nilai digit (hindari
                    // \\fs, \\bord, \\shad, \\fsp, dst)
                    var mm = tok.match(/\\([ibus])(\d*)(?![a-zA-Z0-9])/gi) || [];
                    for (var j = 0; j < mm.length; j++) {
                        var mv = mm[j].match(/^\\([ibus])(\d*)$/i);
                        var t = mv[1].toLowerCase();
                        var v = mv[2];
                        var on = v !== '' && (v === '1' || parseInt(v, 10) > 1);
                        var pos = open.indexOf(t);
                        if (on && pos === -1) {
                            out += openMap[t];
                            open.push(t);
                        } else if (!on && pos !== -1) {
                            for (var e = open.length - 1; e >= pos; e--) out += closeMap[open[e]];
                            open.splice(pos);
                            for (var r = 0; r < open.length; r++) out += openMap[open[r]];
                        }
                    }
                    continue;
                }
                out += tok;
            }
            for (var e2 = open.length - 1; e2 >= 0; e2--) out += closeMap[open[e2]];
            return out;
        }

        function assToHtml(text, enableStylePreview) {
            var result = text;
            
            if (enableStylePreview) {
                // Extended ASS tag parsing for style preview
                // Order matters: specific â†’ general
                
                // Font color: {\c&HBBGGRR&} (BGR format)
                result = result.replace(/\{\\c&H([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})&?\}/g, function(m, b, g, r) {
                    return '<span style="color:#' + r + g + b + '">';
                });
                result = result.replace(/\{\\c\}/g, '</span>');
                
                // Font size: {\fs20}
                result = result.replace(/\{\\fs(\d+)\}/g, '<span style="font-size:$1px">');
                
                // Font name: {\fnArial}
                result = result.replace(/\{\\fn([^}]+)\}/g, '<span style="font-family:\'$1\'">');
                
                // Bold/Italic/Underline/Strike ditangani assStatefulTags (stateful,
                // tag tidak tertutup tetap berlaku sampai akhir baris)
                
                // Border/outline: {\bord2}
                result = result.replace(/\{\\bord(\d+(?:\.\d+)?)\}/g, function(m, v) {
                    return '<span style="text-shadow:0 0 ' + (parseFloat(v) * 2) + 'px #000">';
                });
                
                // Shadow: {\shad2}
                result = result.replace(/\{\\shad(\d+(?:\.\d+)?)\}/g, function(m, v) {
                    var offset = parseFloat(v);
                    return '<span style="text-shadow:' + offset + 'px ' + offset + 'px ' + (offset * 2) + 'px #000">';
                });
                
                // Alignment: {\an8} (1=bottom-left, 2=bottom-center, 3=bottom-right, 7=top-left, 8=top-center, 9=top-right)
                result = result.replace(/\{\\an(\d+)\}/g, function(m, v) {
                    var alignMap = {'1':'left','2':'center','3':'right','4':'left','5':'center','6':'right','7':'left','8':'center','9':'right'};
                    var valignMap = {'1':'','2':'','3':'','4':'','5':'','6':'','7':'','8':'','9':''};
                    return '<span style="display:block;text-align:' + (alignMap[v] || 'center') + '">';
                });
            }
            
            // Bold/Italic/Underline/Strike: stateful, selalu aktif
            result = assStatefulTags(result);
            
            // Remove any remaining ASS tags
            result = result.replace(/\{[^}]*\}/g, '');
            
            // Close any unclosed tags from style preview
            if (enableStylePreview) {
                // Count open spans and close them
                var openCount = (result.match(/<span/g) || []).length;
                var closeCount = (result.match(/<\/span>/g) || []).length;
                for (var i = closeCount; i < openCount; i++) {
                    result += '</span>';
                }
            }
            
            // Hard break ASS (\N, \n) dan hard space (\h) sebelum newline HTML
            result = result.replace(/\\N/g, '<br>').replace(/\\n/g, '<br>').replace(/\\h/g, ' ');
            return result.replace(/\n/g, '<br>');
        }
        
        function htmlToAss(html) {
            var text = html
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<b>(.*?)<\/b>/gi, '{\\b1}$1{\\b0}')
                .replace(/<i>(.*?)<\/i>/gi, '{\\i1}$1{\\i0}')
                .replace(/<u>(.*?)<\/u>/gi, '{\\u1}$1{\\u0}')
                .replace(/<s>(.*?)<\/s>/gi, '{\\s1}$1{\\s0}')
                .replace(/<[^>]*>/g, '')
                .replace(/&nbsp;/g, ' ');
            return $('<div>').html(text).text().trim();
        }

        function resizeVideoPanel(delta) {
            const panel = document.getElementById('videoPanel');
            const defaultHeight = 280;
            const largeHeight = 500;
            const minHeight = 150;
            
            if (delta > 0) {
                // Toggle between default and large
                if (!isVideoLarge) {
                    panel.style.minHeight = largeHeight + 'px';
                    panel.style.height = largeHeight + 'px';
                    isVideoLarge = true;
                } else {
                    panel.style.minHeight = defaultHeight + 'px';
                    panel.style.height = defaultHeight + 'px';
                    isVideoLarge = false;
                }
            } else {
                // Shrink
                const currentHeight = parseInt(panel.style.minHeight) || defaultHeight;
                const newHeight = Math.max(minHeight, currentHeight - 50);
                panel.style.minHeight = newHeight + 'px';
                panel.style.height = newHeight + 'px';
                isVideoLarge = false;
            }
        }

        // ======= Subtitle Position Toggle =======
        function toggleSubtitlePosition() {
            const overlay = document.getElementById('videoSubtitleOverlay');
            const icon = document.getElementById('subtitlePosIcon');
            overlay.classList.toggle('top');
            const isTop = overlay.classList.contains('top');
            icon.className = isTop ? 'fas fa-chevron-up' : 'fas fa-chevron-down';
            localStorage.setItem('subtitlePosition', isTop ? 'top' : 'bottom');
        }

        // ======= Panels =======
        function togglePanel(header) {
            header.closest('.panel-section').classList.toggle('collapsed');
        }

        // ======= Modals =======
        function showShortcuts() {
            $('#shortcutsModal').addClass('active');
        }

        function formatTimecode(seconds) {
            // Bulatkan total ms dulu supaya bebas dari floating-point error
            // (mis. seconds=1.9999 -> (s%1)*1000 = 999.9... round ke 1000, bukan '1000')
            const totalMs = Math.max(0, Math.round(seconds * 1000));
            const h = String(Math.floor(totalMs / 3600000)).padStart(2, '0');
            const m = String(Math.floor((totalMs % 3600000) / 60000)).padStart(2, '0');
            const s = String(Math.floor((totalMs % 60000) / 1000)).padStart(2, '0');
            const ms = String(totalMs % 1000).padStart(3, '0');
            return h + ':' + m + ':' + s + ',' + ms;
        }
        
        function secondsToDuration(seconds) {
            const h = Math.floor(seconds / 3600);
            const m = Math.floor((seconds % 3600) / 60);
            const s = Math.floor(seconds % 60);
            return h + 'h ' + m + 'm ' + s + 's';
        }

        var _historySearchTerm = '';
        
        function showVersionHistory() {
            _historySearchTerm = '';
            $('#historySearch').val('');
            refreshHistoryList();
            openModal('versionHistoryModal');
        }
        
        function filterHistory(term) {
            _historySearchTerm = term;
            refreshHistoryList();
        }

        function openModal(id) {
            $('#' + id).addClass('active');
        }

        // ======= Confirm Dialog =======
        var _confirmCallback = null;
        function showConfirm(title, message, callback) {
            $('#confirmTitle').text(title);
            $('#confirmMessage').text(message);
            $('#confirmOkText').text(title);
            _confirmCallback = callback;
            $('#confirmModal').addClass('active');
            $('#confirmModal #confirmOk').off('click').on('click', function() {
                $('#confirmModal').removeClass('active');
                if (_confirmCallback) { _confirmCallback(); _confirmCallback = null; }
            });
            $('#confirmModal #confirmCancel, #confirmModal #confirmClose').off('click').on('click', function() {
                $('#confirmModal').removeClass('active');
                _confirmCallback = null;
            });
        }

        // ======= Delete Confirm Toggle =======
        // Default nyala (true). Pilihan disimpan di localStorage.
        function isDeleteConfirmEnabled() {
            return localStorage.getItem('deleteWarnConfirm') !== '0';
        }

        // ======= Toast =======
        function showToast(message, type = 'success') {
            let container = $('.toast-container');
            if (!container.length) {
                container = $('<div class="toast-container"></div>');
                $('body').append(container);
            }
            
            const icons = {
                success: 'fa-check-circle',
                error: 'fa-times-circle',
                warning: 'fa-exclamation-triangle',
                info: 'fa-info-circle'
            };
            
            const toast = $(`<div class="toast ${type}">
                <i class="fas ${icons[type]}"></i>
                <p>${message}</p>
            </div>`);
            
            container.append(toast);
            
            setTimeout(function() {
                toast.remove();
            }, 3000);
        }

        // ======= Theme Toggle =======
        function toggleTheme() {
            const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
            const newTheme = currentTheme === 'light' ? 'dark' : 'light';
            localStorage.setItem('theme', newTheme);
            applyTheme(newTheme);
        }
        
        function applyTheme(theme) {
            document.documentElement.setAttribute('data-theme', theme);
            const iconBtn = document.querySelector('#themeToggle i');
            if (iconBtn) {
                if (theme === 'dark') {
                    iconBtn.classList.remove('fa-moon');
                    iconBtn.classList.add('fa-sun');
                } else {
                    iconBtn.classList.remove('fa-sun');
                    iconBtn.classList.add('fa-moon');
                }
            }
        }
