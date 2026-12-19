// ==========================================
// FULL SCRIPT - BACKEND EXPRESS (+ STOK HAYAT & EXP DATE KEMASAN)
// ==========================================

const express = require('express');
const axios = require('axios');
const path = require('path');
const app = express();

app.use(express.static(path.join(__dirname, '../public')));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '../views'));

function splitCSV(line) {
    const result = [];
    let cur = '';
    let inQuote = false;
    if (!line) return [];
    for (let char of line) {
        if (char === '"') inQuote = !inQuote;
        else if (char === ',' && !inQuote) { result.push(cur.trim()); cur = ''; }
        else cur += char;
    }
    result.push(cur.trim());
    return result;
}

function formatRP(angkaStr) {
    if (!angkaStr || angkaStr === "0" || angkaStr === "-") return "0";
    let bersih = angkaStr.replace(/[^\d-]/g, "");
    if (bersih === "" || bersih === "-") return "0";
    let isMinus = bersih.startsWith("-");
    let angka = Math.abs(parseInt(bersih));
    let formatted = "Rp " + angka.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return isMinus ? "-" + formatted : "+ " + formatted;
}

// HELPER FUNCTION: Ubah desimal ke pecahan ("2,5 ikat" -> "2 ½ ikat") & tambahkan penanda MERAH jika < 3
function formatPecahanIkat(val) {
    if (!val || val === "-" || val.trim() === "" || val.trim() === "0") {
        return "";
    }

    let rawStr = val.toString().trim();
    let unitTxt = rawStr.replace(/[0-9.,-]/g, '').trim();
    let angkaBersih = rawStr.replace(/,/g, '.').replace(/[^0-9.-]/g, '');
    let num = parseFloat(angkaBersih);

    if (isNaN(num)) return rawStr;

    let utuh = Math.floor(Math.abs(num));
    let sisa = Math.abs(num) - utuh;
    let pecahanTxt = "";

    if (Math.abs(sisa - 0.25) < 0.05) pecahanTxt = "¼";
    else if (Math.abs(sisa - 0.5) < 0.05) pecahanTxt = "½";
    else if (Math.abs(sisa - 0.75) < 0.05) pecahanTxt = "¾";
    else if (Math.abs(sisa - 0.33) < 0.05) pecahanTxt = "⅓";
    else if (Math.abs(sisa - 0.66) < 0.05) pecahanTxt = "⅔";
    else if (sisa >= 0.95) { utuh += 1; pecahanTxt = ""; }

    let prefix = num < 0 ? "-" : "";
    let hasilAngka = "";

    if (utuh === 0 && pecahanTxt !== "") {
        hasilAngka = prefix + pecahanTxt;
    } else if (pecahanTxt !== "") {
        hasilAngka = prefix + utuh + " " + pecahanTxt;
    } else {
        hasilAngka = prefix + utuh;
    }

    let teksHasil = hasilAngka + (unitTxt ? " " + unitTxt : "");

    if (num < 3) {
        return `<span class="text-merah-bold">${teksHasil}</span>`;
    } else {
        return `<span class="text-hijau-bold">${teksHasil}</span>`;
    }
}

// Helper parsing 1 blok tabel stok (bisa dipakai untuk SARINA maupun HAYAT)
function parseStockBlock(lines, startRowIndex, colMap) {
    return lines.slice(startRowIndex).map(l => {
        const c = splitCSV(l);
        const nama = (c[colMap.nama] || "").trim();
        const qtyRaw = c[colMap.qty];
        const qty = parseFloat((qtyRaw || "0").toString().replace(/,/g, '.'));
        const safeQty = isNaN(qty) ? 0 : qty;

        // Skip kalau baris header ulang / kosong
        if (!nama || nama.toLowerCase() === "product" || nama.toLowerCase() === "hayat") {
            return null;
        }

        let status = "TERSEDIA";
        if (safeQty <= 0) status = "OUT OF STOCK";
        else if (safeQty <= 2) status = "LOW";

        return {
            nama,
            qty: safeQty,
            satuan: (c[colMap.satuan] || "").trim(),
            display: (c[colMap.display] || "0").trim(),
            statusTxt: status
        };
    }).filter(Boolean);
}

app.get('/', async (req, res) => {
    try {
        // 1. DAFTAR URL SOURCE GOOGLE SHEETS (Tanpa Kas)
        const urlS = "https://docs.google.com/spreadsheets/d/1xTVwqw9a3BMrmHEir9wQEidVxIgUhvCP_qj8jHY0u7w/export?format=csv&gid=0";
        const urlR = "https://docs.google.com/spreadsheets/d/16N1Jpc11GUJyKqpyEvueKx0ccroVJfG-s6yP3DxxyX4/export?format=csv&gid=0";
        const urlP = "https://docs.google.com/spreadsheets/d/1CmfqkuK2w9GDuohbFIandJGLnlZMrwR-19m5hMA7E4E/export?format=csv&gid=0";

        const [resS, resR, resP] = await Promise.all([
            axios.get(urlS).catch(err => { console.error("Error Stok:", err.message); return { data: "" }; }),
            axios.get(urlR).catch(err => { console.error("Error Ship:", err.message); return { data: "" }; }),
            axios.get(urlP).catch(err => { console.error("Error Pack:", err.message); return { data: "" }; })
        ]);

        // 2. PARSING DATA TAB STOK PRODUK (SARINA: A-D | HAYAT: F-I)
        let lastUpdate = "-";
        let stocks = [];
        let hayatStocks = [];

        if (resS.data) {
            const linesS = resS.data.split(/\r?\n/);
            lastUpdate = splitCSV(linesS[0])[0] || "-";

            // Sarina (Kolom A=0, B=1, C=2, D=3)
            stocks = parseStockBlock(linesS, 13, {
                nama: 0,
                qty: 1,
                satuan: 2,
                display: 3
            });

            // Hayat (Kolom F=5, G=6, H=7, I=8) - sesuaikan startRow jika baris awalnya beda
            const startRowHayat = 13;
            hayatStocks = parseStockBlock(linesS, startRowHayat, {
                nama: 5,
                qty: 6,
                satuan: 7,
                display: 8
            });
        }

        // 3. PARSING DATA TAB PENGIRIMAN
        let shippingAll = [];
        if (resR.data) {
            shippingAll = resR.data.split(/\r?\n/).slice(3).map(l => {
                const c = splitCSV(l);
                return {
                    tgl: c[6] || "", spx: c[7] || "0", jne: c[8] || "0", jnt: c[9] || "0", sd: c[10] || "0", tot: c[11] || "0"
                };
            }).filter(i => i.tgl && i.tgl !== "0");
        }

        // 4. PARSING DATA TAB PACKAGING (STOK KEMASAN) & EXP DATE KEMASAN
        let packagingAll = [];
        let expDateKemasan = [];
        let packHeaders = [];
        let lastUpdatePack = "-";

        if (resP.data && resP.data.trim() !== "") {
            const linesP = resP.data
                .split(/\r?\n/)
                .filter(line => line.trim() !== "");

            if (linesP.length > 1) {
                const barisKedua = splitCSV(linesP[1]);
                if (barisKedua[12] && barisKedua[12].trim() !== "") {
                    lastUpdatePack = barisKedua[12].trim();
                }
            }

            if (linesP.length > 0) {
                const barisPertama = splitCSV(linesP[0]);
                for (let h = 1; h < barisPertama.length; h++) {
                    let headName = barisPertama[h] ? barisPertama[h].trim() : "";
                    if (!headName || h >= 11 || headName.toLowerCase().includes("update") || headName.toLowerCase().includes("exp")) break;
                    packHeaders.push(headName.toUpperCase());
                }
            }

            for (let i = 1; i < linesP.length; i++) {
                const c = splitCSV(linesP[i]);

                if (!c[0] || c[0].trim() === "" || c[0].toLowerCase() === "product") continue;

                let listVarian = [];

                for (let vIdx = 0; vIdx < packHeaders.length; vIdx++) {
                    let nilaiKolom = c[vIdx + 1];
                    let valClean = (nilaiKolom && nilaiKolom.trim() !== "") ? nilaiKolom.trim() : "-";
                    let formattedHTML = formatPecahanIkat(valClean);
                    listVarian.push(formattedHTML);
                }

                let expDateVal = (c[11] && c[11].trim() !== "") ? c[11].trim() : "-";

                packagingAll.push({
                    nama: c[0].trim(),
                    gramasi: c[1] || "-",
                    expDate: expDateVal,
                    listVarian
                });

                expDateKemasan.push({
                    nama: c[0].trim(),
                    expDate: expDateVal
                });
            }
        }

        if (lastUpdatePack === "-") {
            lastUpdatePack = "Belum Diupdate";
        }

        // 5. RENDER KE VIEW
        res.render('index', {
            stocks,
            hayatStocks,
            shippingAll,
            packagingAll,
            expDateKemasan,
            packHeaders,
            lastUpdate,
            lastUpdatePack
        });
    } catch (e) {
        console.error("Fatal Error Dashboard:", e);
        res.status(500).send("Gagal memuat data operasional: " + e.message);
    }
});

module.exports = app;
