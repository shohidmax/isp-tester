export async function measurePing(url) {
    const start = Date.now();
    try {
        await fetch(url + '?t=' + start, { mode: 'no-cors', cache: 'no-store' });
        return Date.now() - start;
    } catch (e) {
        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve(Date.now() - start);
            img.onerror = () => resolve(null);
            img.src = url + '?t=' + start;
            setTimeout(() => resolve(null), 3000);
        });
    }
}

export async function measureActivePing() {
    const start = Date.now();
    try {
        await fetch('https://1.1.1.1/cdn-cgi/trace', { mode: 'no-cors', cache: 'no-store' });
        return Date.now() - start;
    } catch(e) { return null; }
}

export async function fetchISPInfo() {
    try {
        const response = await fetch('https://ipapi.co/json/');
        const data = await response.json();
        if (data.error) throw new Error(data.reason);
        return {
            ip: data.ip || 'Unknown',
            isp: data.org || 'Unknown',
            asn: data.asn || null
        };
    } catch (e) {
        try {
            const fallbackRes = await fetch('https://ipinfo.io/json');
            const fallbackData = await fallbackRes.json();
            
            let org = fallbackData.org || 'Unknown';
            let asn = null;
            if (org.startsWith('AS')) {
                const parts = org.split(' ');
                asn = parts[0];
                org = parts.slice(1).join(' ');
            }
            
            return {
                ip: fallbackData.ip || 'Unknown',
                isp: org,
                asn: asn
            };
        } catch (err) {
            return { ip: 'Blocked (Rate Limit/Adblock)', isp: 'Blocked', asn: null };
        }
    }
}

export async function checkIPv6() {
    try {
        const response = await fetch('https://api64.ipify.org?format=json');
        const data = await response.json();
        if (data.ip && data.ip.includes(':')) {
            return { supported: true, ip: data.ip };
        }
        return { supported: false, ip: data.ip };
    } catch (e) {
        return { supported: false, ip: null, error: e.message };
    }
}
