// Doctor-Pharma Payment Check
// Client-side search over letter-sharded index + MD5-keyed detail shards

(function() {
    'use strict';

    const BASE = '';
    let stats = null;
    let searchCache = {};  // letter -> entries array
    let detailCache = {};  // shard key -> records
    let searchTimeout = null;

    // Payment type colors
    const TYPE_COLORS = [
        '#cc7744', '#4488cc', '#44aa66', '#aa44aa',
        '#cc4444', '#44aaaa', '#aaaa44', '#8866cc',
        '#cc6688', '#66aa88', '#aa8844', '#6688aa',
        '#aa6644', '#44aa88', '#8844aa', '#cc8866'
    ];

    // Format currency
    function fmt(n) {
        if (n >= 1e9) return '$' + (n / 1e9).toFixed(1) + 'B';
        if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
        if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
        return '$' + n.toFixed(0);
    }

    function fmtFull(n) {
        return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtInt(n) {
        return n.toLocaleString('en-US');
    }

    function amountClass(n) {
        if (n >= 100000) return 'very-high';
        if (n >= 10000) return 'high';
        return '';
    }

    // Load stats and render initial state
    async function init() {
        try {
            const resp = await fetch(BASE + 'data/stats.json');
            stats = await resp.json();
            renderStats();
            renderTopLists();
        } catch (e) {
            console.error('Failed to load stats:', e);
        }

        document.getElementById('searchInput').addEventListener('input', onSearchInput);
        document.getElementById('detailOverlay').addEventListener('click', function(e) {
            if (e.target === this) closeDetail();
        });
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') closeDetail();
        });
    }

    function renderStats() {
        document.getElementById('statRecipients').textContent = fmtInt(stats.total_recipients);
        document.getElementById('statTotal').textContent = fmt(stats.total_amount);
        document.getElementById('statTransactions').textContent = fmtInt(stats.total_transactions);
        document.getElementById('statCompanies').textContent = fmtInt(stats.top_companies.length) + '+';
    }

    function renderTopLists() {
        // Top recipients
        let html = '';
        stats.top_recipients.slice(0, 15).forEach(function(r, i) {
            html += '<div class="top-card" data-hash="' + r.hash + '">' +
                '<div class="top-card-rank">' + (i + 1) + '</div>' +
                '<div class="top-card-info">' +
                '<div class="top-card-name">' + esc(r.name) + '</div>' +
                '<div class="top-card-meta">' + esc(r.specialty || '') +
                (r.location ? ' &mdash; ' + esc(r.location) : '') + '</div>' +
                '</div>' +
                '<div class="top-card-amount">' + fmt(r.total) + '</div>' +
                '</div>';
        });
        document.getElementById('topRecipients').innerHTML = html;

        // Add click handlers
        document.querySelectorAll('#topRecipients .top-card').forEach(function(el) {
            el.addEventListener('click', function() {
                loadDetail(this.dataset.hash);
            });
        });

        // Top companies
        html = '';
        stats.top_companies.slice(0, 15).forEach(function(c, i) {
            html += '<div class="company-index-row">' +
                '<div class="company-index-name">' + esc(c.name) + '</div>' +
                '<div class="company-index-recipients">' + fmtInt(c.recipients) + ' physicians</div>' +
                '<div class="company-index-amount">' + fmt(c.amount) + '</div>' +
                '</div>';
        });
        document.getElementById('topCompanies').innerHTML = html;

        // Payment types
        html = '';
        stats.payment_types.forEach(function(pt) {
            html += '<div class="payment-type-row">' +
                '<div class="payment-type-name">' + esc(pt.type) + '</div>' +
                '<div class="payment-type-amount">' + fmt(pt.amount) + '</div>' +
                '</div>';
        });
        document.getElementById('paymentTypes').innerHTML = html;
    }

    function onSearchInput(e) {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(function() { doSearch(e.target.value); }, 200);
    }

    async function doSearch(query) {
        query = query.trim();
        if (query.length < 2) {
            document.getElementById('results').innerHTML = '';
            document.getElementById('topLists').style.display = '';
            return;
        }

        document.getElementById('topLists').style.display = 'none';

        // Determine which shard to load (first letter of query)
        var letter = query[0].toUpperCase();
        if (!/[A-Z]/.test(letter)) letter = '_';
        var shardKey = letter.toLowerCase();

        // Load shard if not cached
        if (!searchCache[shardKey]) {
            document.getElementById('results').innerHTML =
                '<div class="loading"><span class="spinner"></span>Loading index...</div>';
            try {
                var resp = await fetch(BASE + 'data/s/' + shardKey + '.json');
                searchCache[shardKey] = await resp.json();
            } catch (e) {
                document.getElementById('results').innerHTML =
                    '<div class="loading">No results found.</div>';
                return;
            }
        }

        var entries = searchCache[shardKey];
        var q = query.toLowerCase();

        // Filter and score
        var matches = [];
        for (var i = 0; i < entries.length; i++) {
            var entry = entries[i];
            var name = entry.n.toLowerCase();
            if (name.indexOf(q) !== -1) {
                // Score: exact last name start > name contains
                var score = 0;
                var parts = name.split(/[\s,]+/);
                for (var j = 0; j < parts.length; j++) {
                    if (parts[j].indexOf(q) === 0) { score = 2; break; }
                }
                if (score === 0) score = 1;
                // Boost by amount (log scale)
                score += Math.log10(entry.t + 1) / 10;
                matches.push({ entry: entry, score: score });
            }
        }

        matches.sort(function(a, b) { return b.score - a.score; });
        var shown = matches.slice(0, 50);

        if (shown.length === 0) {
            document.getElementById('results').innerHTML =
                '<div class="loading">No physicians found matching "' + esc(query) + '"</div>';
            return;
        }

        var html = '<div class="results-count">' + fmtInt(matches.length) +
            ' physician' + (matches.length !== 1 ? 's' : '') + ' found' +
            (matches.length > 50 ? ' (showing top 50)' : '') + '</div>';

        shown.forEach(function(m) {
            var e = m.entry;
            var cls = amountClass(e.t);
            html += '<div class="result-card" data-hash="' + e.h + '">' +
                '<div class="result-amount ' + cls + '">' + fmt(e.t) + '</div>' +
                '<div class="result-name">' + esc(e.n) + '</div>' +
                '<div class="result-meta">' +
                (e.s ? esc(e.s) : '') +
                (e.l ? (e.s ? ' &mdash; ' : '') + esc(e.l) : '') +
                ' &middot; ' + fmtInt(e.x) + ' transactions</div>' +
                '</div>';
        });

        document.getElementById('results').innerHTML = html;

        // Add click handlers
        document.querySelectorAll('.result-card').forEach(function(el) {
            el.addEventListener('click', function() {
                loadDetail(this.dataset.hash);
            });
        });
    }

    async function loadDetail(hash) {
        var shardKey = hash.substring(0, 2);

        // Load detail shard if not cached
        if (!detailCache[shardKey]) {
            showDetailLoading();
            try {
                var resp = await fetch(BASE + 'data/d/' + shardKey + '.json');
                detailCache[shardKey] = await resp.json();
            } catch (e) {
                document.getElementById('detailPanel').innerHTML =
                    '<button class="detail-close" onclick="closeDetail()">&times;</button>' +
                    '<div class="loading">Detail not available for this physician. ' +
                    'Records with less than $50 in payments don\'t have full breakdowns.</div>';
                document.getElementById('detailOverlay').classList.add('active');
                return;
            }
        }

        var record = detailCache[shardKey][hash];
        if (!record) {
            document.getElementById('detailPanel').innerHTML =
                '<button class="detail-close" onclick="closeDetail()">&times;</button>' +
                '<div class="loading">Detail not available. Records with less than $50 in total payments don\'t have full breakdowns.</div>';
            document.getElementById('detailOverlay').classList.add('active');
            return;
        }

        renderDetail(record);
    }

    function showDetailLoading() {
        document.getElementById('detailPanel').innerHTML =
            '<button class="detail-close" onclick="closeDetail()">&times;</button>' +
            '<div class="loading"><span class="spinner"></span>Loading details...</div>';
        document.getElementById('detailOverlay').classList.add('active');
    }

    function renderDetail(r) {
        var cls = amountClass(r.t);
        var location = '';
        if (r.c && r.st) location = r.c + ', ' + r.st;
        else if (r.st) location = r.st;

        var html = '<button class="detail-close" onclick="closeDetail()">&times;</button>';
        html += '<div class="detail-name">' + esc(r.n) + '</div>';
        if (r.s) html += '<div class="detail-specialty">' + esc(r.s) + '</div>';
        if (location) html += '<div class="detail-location">' + esc(location) + '</div>';
        html += '<div class="detail-total ' + cls + '">' + fmtFull(r.t) + '</div>';
        html += '<div class="detail-tx">' + fmtInt(r.x) + ' transactions from ' +
            fmtInt(r.nc) + ' companies</div>';

        // Payment type breakdown bar
        if (r.pt && r.pt.length > 0) {
            html += '<div class="detail-section-title">Payment Breakdown</div>';
            html += '<div class="type-bar">';
            r.pt.forEach(function(pt, i) {
                var pct = (pt[1] / r.t * 100).toFixed(1);
                html += '<div class="type-bar-segment" style="width:' + pct +
                    '%;background:' + TYPE_COLORS[i % TYPE_COLORS.length] + '"></div>';
            });
            html += '</div>';
            html += '<div class="type-legend">';
            r.pt.forEach(function(pt, i) {
                html += '<div class="type-legend-item">' +
                    '<div class="type-dot" style="background:' + TYPE_COLORS[i % TYPE_COLORS.length] + '"></div>' +
                    '<span class="type-label">' + esc(pt[0]) + '</span> ' +
                    '<span class="type-amount">' + fmt(pt[1]) + '</span>' +
                    '</div>';
            });
            html += '</div>';
        }

        // Company list
        if (r.co && r.co.length > 0) {
            html += '<div class="detail-section-title">Companies Making Payments</div>';
            r.co.forEach(function(c) {
                html += '<div class="company-row">' +
                    '<div class="company-name">' + esc(c[0]) + '</div>' +
                    '<div class="company-amount">' + fmtFull(c[1]) + '</div>' +
                    '</div>';
            });
        }

        html += '<a class="cms-link" href="https://openpaymentsdata.cms.gov/" target="_blank">' +
            'View on CMS Open Payments &rarr;</a>';

        document.getElementById('detailPanel').innerHTML = html;
        document.getElementById('detailOverlay').classList.add('active');

        // Wire up close button
        document.querySelector('.detail-close').addEventListener('click', closeDetail);
    }

    window.closeDetail = function() {
        document.getElementById('detailOverlay').classList.remove('active');
    };

    function esc(s) {
        if (!s) return '';
        var d = document.createElement('div');
        d.textContent = s;
        return d.innerHTML;
    }

    init();
})();
