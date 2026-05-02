'use client';

import { useState, useEffect, useRef } from 'react';
import { app, auth, db, signInAnonymously, onAuthStateChanged, doc, setDoc, getDoc } from '@/lib/firebase';
import { measurePing, measureActivePing, fetchISPInfo, checkIPv6 } from '@/lib/diagnostics';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Title, Tooltip, Legend);

export default function Home() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [user, setUser] = useState(null);
  
  // App State
  const [isMonitoring, setIsMonitoring] = useState(true);
  const [targets, setTargets] = useState([
    { id: '1', name: 'Cloudflare (Global)', url: 'https://1.1.1.1/favicon.ico', color: '#3b82f6' },
    { id: '2', name: 'Google (Search)', url: 'https://www.google.com/favicon.ico', color: '#10b981' }
  ]);
  const [stats, setStats] = useState({ disconnects: 0, totalChecks: 0, successChecks: 0, failedChecks: 0 });
  const [pings, setPings] = useState([]);
  const [chartData, setChartData] = useState({ labels: [], datasets: [] });
  const [logs, setLogs] = useState([]);
  
  const [newTargetName, setNewTargetName] = useState('');
  const [newTargetUrl, setNewTargetUrl] = useState('');

  // Diagnostic State
  const [diagStatus, setDiagStatus] = useState('Ready');
  const [isDiagRunning, setIsDiagRunning] = useState(false);
  const [ispInfo, setIspInfo] = useState({ ip: 'Checking...', isp: 'Checking...', asn: null });
  const [metrics, setMetrics] = useState({
    dnsSpeed: '--', dlSpeed: '0.00', ulSpeed: '0.00',
    bufferbloatGrade: 'N/A', bufferbloatColor: 'text-slate-300', bufferbloatDetail: 'Run test to calculate',
    avgPing: '-- ms', jitter: '-- ms', packetLoss: '-- %', lossDetail: 'Waiting...'
  });

  // Security Test State
  const [leakStatus, setLeakStatus] = useState({
    testing: false, webrtcIps: 'None detected yet',
    msg: '', colorClass: 'hidden'
  });
  const [dohStatus, setDohStatus] = useState({ testing: false, logs: ['> Ready to test DoH via Cloudflare...'] });
  const [ipv6Info, setIpv6Info] = useState({ checking: false, supported: false, ip: 'Not Checked' });

  // Gaming & Streaming State
  const [gamingPings, setGamingPings] = useState([
    { name: 'SG Valorant (Riot)', url: 'https://dynamodb.ap-southeast-1.amazonaws.com/ping', ping: '--' },
    { name: 'Mumbai CS2 (Valve)', url: 'https://dynamodb.ap-south-1.amazonaws.com/ping', ping: '--' },
    { name: 'Dubai (AWS ME)', url: 'https://dynamodb.me-south-1.amazonaws.com/ping', ping: '--' },
    { name: 'Frankfurt (EU)', url: 'https://dynamodb.eu-central-1.amazonaws.com/ping', ping: '--' },
  ]);
  const [gamingPingTesting, setGamingPingTesting] = useState(false);
  const [streamingTest, setStreamingTest] = useState({ testing: false, status: 'Ready to test' });

  useEffect(() => {
    initChartDatasets();
    initAuth();
  }, []);

  useEffect(() => {
    if (user) {
      loadSettings();
      fetchISPInfo().then(info => setIspInfo(info));
    }
  }, [user]);

  // Use refs to avoid closure stale state in the interval
  const stateRef = useRef({ isMonitoring, targets, stats, pings, chartData, user });
  useEffect(() => {
    stateRef.current = { isMonitoring, targets, stats, pings, chartData, user };
  }, [isMonitoring, targets, stats, pings, chartData, user]);

  useEffect(() => {
    const cycle = async () => {
      const current = stateRef.current;
      if (!current.isMonitoring) return;

      let newStats = { ...current.stats, totalChecks: current.stats.totalChecks + 1 };
      const now = new Date().toLocaleTimeString();
      
      let newLabels = [...current.chartData.labels, now];
      if (newLabels.length > 30) newLabels.shift();

      let anySuccess = false;
      let cyclePing = 0;
      
      let newDatasets = current.chartData.datasets.map((dataset, i) => {
        return { ...dataset, data: [...dataset.data] };
      });

      for (let i = 0; i < current.targets.length; i++) {
        const ping = await measurePing(current.targets[i].url);
        
        if (newDatasets[i]) {
          newDatasets[i].data.push(ping || 0);
          if (newDatasets[i].data.length > 30) newDatasets[i].data.shift();
        }

        if (ping !== null) {
          anySuccess = true;
          cyclePing = ping;
        }
      }

      let newPings = [...current.pings];
      if (anySuccess) {
        newStats.successChecks++;
        newPings.push(cyclePing);
        if (newPings.length > 20) newPings.shift();
      } else {
        newStats.failedChecks++;
        newStats.disconnects++;
        addLog("Packet Loss! Connectivity fail hoyeche.", "error");
      }

      setStats(newStats);
      setPings(newPings);
      setChartData({ labels: newLabels, datasets: newDatasets });
      
      // Update UI metrics
      const loss = newStats.totalChecks > 0 ? ((newStats.failedChecks / newStats.totalChecks) * 100).toFixed(1) : 0;
      
      let newMetrics = { ...metrics };
      newMetrics.packetLoss = loss + "%";
      newMetrics.lossDetail = `${newStats.failedChecks} packets lost`;
      
      if (newPings.length > 2) {
        let jitterSum = 0;
        for(let i=1; i<newPings.length; i++) jitterSum += Math.abs(newPings[i] - newPings[i-1]);
        const jitter = (jitterSum / (newPings.length - 1)).toFixed(1);
        newMetrics.jitter = jitter + " ms";
        const avgP = Math.round(newPings.reduce((a,b)=>a+b,0)/newPings.length);
        newMetrics.avgPing = avgP + " ms";
      }
      setMetrics(prev => ({...prev, ...newMetrics}));

      if (newStats.totalChecks % 5 === 0 && current.user) {
        try {
          const settingsRef = doc(db, 'artifacts', 'pro-network-monitor', 'users', current.user.uid, 'settings', 'config');
          setDoc(settingsRef, { targets: current.targets, stats: newStats }, { merge: true });
        } catch(e){}
      }
    };

    const interval = setInterval(cycle, 4000);
    return () => clearInterval(interval);
  }, [metrics]);

  const initAuth = async () => {
    try {
      await signInAnonymously(auth);
    } catch(e) { console.error("Auth error", e); }
    onAuthStateChanged(auth, u => setUser(u));
  };

  const loadSettings = async () => {
    const settingsRef = doc(db, 'artifacts', 'pro-network-monitor', 'users', user.uid, 'settings', 'config');
    try {
      const snap = await getDoc(settingsRef);
      if (snap.exists()) {
        const data = snap.data();
        if (data.targets) setTargets(data.targets);
        if (data.stats) setStats(data.stats);
      }
    } catch(e){}
  };

  const initChartDatasets = () => {
    setChartData(prev => ({
      ...prev,
      datasets: targets.map(t => ({
        label: t.name,
        data: [],
        borderColor: t.color,
        backgroundColor: t.color + '11',
        borderWidth: 2,
        tension: 0.4,
        pointRadius: 0
      }))
    }));
  };

  useEffect(() => {
    initChartDatasets();
  }, [targets]);

  const addLog = (msg, type) => {
    setLogs(prev => {
      const newLogs = [{ time: new Date().toLocaleTimeString(), msg, type }, ...prev];
      return newLogs.slice(0, 15);
    });
  };

  const addTarget = () => {
    if (!newTargetUrl) return;
    const t = { 
      id: Date.now().toString(), 
      name: newTargetName || 'New Target', 
      url: newTargetUrl, 
      color: '#'+Math.floor(Math.random()*16777215).toString(16) 
    };
    setTargets([...targets, t]);
    setNewTargetName('');
    setNewTargetUrl('');
  };

  const runAdvancedDiagnostics = async () => {
    setIsDiagRunning(true);
    setDiagStatus("Testing DNS...");
    
    try {
      const dnsStart = Date.now();
      await fetch('https://dns.google/resolve?name=example.com', { cache: 'no-store' });
      const dnsTime = Date.now() - dnsStart;
      setMetrics(p => ({ ...p, dnsSpeed: dnsTime + " ms" }));

      const basePing = await measureActivePing() || 0;

      setDiagStatus("Testing Download Speed...");
      let maxPingDuringDl = 0;
      let dlActive = true;
      const dlPingLoop = async () => {
        while(dlActive) {
          const p = await measureActivePing();
          if (p && p > maxPingDuringDl) maxPingDuringDl = p;
          await new Promise(r => setTimeout(r, 200));
        }
      };
      dlPingLoop();

      const dlStart = Date.now();
      try {
        const dlRes = await fetch('https://speed.cloudflare.com/__down?bytes=10000000', { cache: 'no-store' });
        await dlRes.blob();
      } catch(e) {}
      const dlTime = (Date.now() - dlStart) / 1000;
      dlActive = false;
      const dlSpeed = ((10 * 8) / dlTime).toFixed(2);
      setMetrics(p => ({ ...p, dlSpeed }));

      setDiagStatus("Testing Upload Speed...");
      let maxPingDuringUl = 0;
      let ulActive = true;
      const ulPingLoop = async () => {
        while(ulActive) {
          const p = await measureActivePing();
          if (p && p > maxPingDuringUl) maxPingDuringUl = p;
          await new Promise(r => setTimeout(r, 200));
        }
      };
      ulPingLoop();

      const ulStart = Date.now();
      const uploadData = new Uint8Array(2000000);
      try {
        await fetch('https://speed.cloudflare.com/__up', { method: 'POST', body: uploadData, mode: 'no-cors' });
      } catch(e) {}
      const ulTime = (Date.now() - ulStart) / 1000;
      ulActive = false;
      const ulSpeed = ((2 * 8) / ulTime).toFixed(2);
      setMetrics(p => ({ ...p, ulSpeed }));

      const dlBloat = Math.max(0, maxPingDuringDl - basePing);
      const ulBloat = Math.max(0, maxPingDuringUl - basePing);
      const avgBloat = (dlBloat + ulBloat) / 2;
      
      let grade = 'A+'; let gradeColor = 'text-green-500';
      if (avgBloat > 5) { grade = 'A'; gradeColor = 'text-green-400'; }
      if (avgBloat > 15) { grade = 'B'; gradeColor = 'text-yellow-500'; }
      if (avgBloat > 30) { grade = 'C'; gradeColor = 'text-orange-500'; }
      if (avgBloat > 60) { grade = 'D'; gradeColor = 'text-red-400'; }
      if (avgBloat > 100) { grade = 'F'; gradeColor = 'text-red-600'; }

      setMetrics(p => ({
        ...p,
        bufferbloatGrade: grade,
        bufferbloatColor: gradeColor,
        bufferbloatDetail: `+${Math.round(avgBloat)}ms latency under load`
      }));

      setDiagStatus("Diagnostics Complete");
      addLog("Advanced Test completed successfully.", "info");

    } catch(e) {
      setDiagStatus("Error Occurred");
    } finally {
      setTimeout(() => setDiagStatus("Ready"), 3000);
      setIsDiagRunning(false);
    }
  };

  const runLeakTest = async () => {
    setLeakStatus(s => ({ ...s, testing: true, webrtcIps: 'Testing...', colorClass: 'hidden' }));
    
    const rtcPeerConnection = window.RTCPeerConnection || window.mozRTCPeerConnection || window.webkitRTCPeerConnection;
    if (!rtcPeerConnection) {
      setLeakStatus(s => ({ ...s, testing: false, webrtcIps: 'WebRTC not supported' }));
      return;
    }
    
    const pc = new rtcPeerConnection({iceServers: [{urls: "stun:stun.l.google.com:19302"}]});
    pc.createDataChannel("");
    let ips = new Set();
    
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      const ipRegex = /([0-9]{1,3}(\.[0-9]{1,3}){3}|[a-f0-9]{1,4}(:[a-f0-9]{1,4}){7})/g;
      const ipMatch = e.candidate.candidate.match(ipRegex);
      if (ipMatch) ips.add(ipMatch[0]);
    };
    
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
    } catch(e) {}
    
    setTimeout(() => {
      pc.close();
      const found = Array.from(ips);
      if (found.length === 0) {
        setLeakStatus({ testing: false, webrtcIps: "No IPs found via WebRTC", msg: "No WebRTC leaks detected.", colorClass: "bg-green-50 text-green-600 border-green-200 block" });
      } else {
        let hasLeak = false;
        found.forEach(ip => {
          if (ip !== ispInfo.ip && !ip.startsWith('192.168.') && !ip.startsWith('10.') && !ip.startsWith('172.')) {
            hasLeak = true;
          }
        });
        setLeakStatus({ 
          testing: false, 
          webrtcIps: found.join(', '), 
          msg: hasLeak ? "WARNING: Potential VPN/Proxy Leak Detected!" : "All good. Only local IPs or current public IP detected.",
          colorClass: hasLeak ? "bg-red-50 text-red-600 border-red-200 block" : "bg-green-50 text-green-600 border-green-200 block"
        });
      }
    }, 2000);
  };

  const runDoHTest = async () => {
    setDohStatus({ testing: true, logs: ['> Testing Cloudflare DoH...'] });
    const addDohLog = (msg) => setDohStatus(s => ({ ...s, logs: [...s.logs, msg] }));

    try {
      const start = Date.now();
      const res = await fetch('https://cloudflare-dns.com/dns-query?name=example.com&type=A', {
        headers: { 'accept': 'application/dns-json' }
      });
      const data = await res.json();
      const time = Date.now() - start;
      
      if (data.Status === 0 && data.Answer) {
        addDohLog(`<span class="text-green-400">> SUCCESS! Resolved in ${time}ms</span>`);
        data.Answer.forEach(a => addDohLog(`> Result: ${a.data}`));
        addDohLog(`<span class="text-blue-400">> DNS over HTTPS is working correctly.</span>`);
      } else {
        addDohLog(`<span class="text-red-400">> FAILED to resolve record.</span>`);
      }
    } catch(e) {
      addDohLog(`<span class="text-red-400">> ERROR: ${e.message}</span>`);
      addDohLog(`> Your ISP might be blocking DoH.`);
    } finally {
      setDohStatus(s => ({ ...s, testing: false }));
    }
  };

  const testIPv6 = async () => {
    setIpv6Info({ checking: true, supported: false, ip: 'Checking...' });
    const res = await checkIPv6();
    setIpv6Info({ checking: false, supported: res.supported, ip: res.ip || 'Unavailable' });
  };

  const runGamingPings = async () => {
    setGamingPingTesting(true);
    
    const newPings = [...gamingPings];
    for (let i = 0; i < newPings.length; i++) {
        newPings[i].ping = 'Testing...';
        setGamingPings([...newPings]);
        const p = await measurePing(newPings[i].url);
        newPings[i].ping = p !== null ? `${p} ms` : 'Failed';
        setGamingPings([...newPings]);
    }
    
    setGamingPingTesting(false);
  };

  const runStreamingTest = async () => {
      setStreamingTest({ testing: true, status: 'Pinging YouTube Video CDN...' });
      const ytPing = await measurePing('https://redirector.googlevideo.com/generate_204');
      
      setStreamingTest({ testing: true, status: `YouTube Latency: ${ytPing}ms. Checking Netflix...` });
      const nfPing = await measurePing('https://www.netflix.com/favicon.ico');
      
      setStreamingTest({ testing: false, status: `YouTube: ${ytPing}ms | Netflix: ${nfPing}ms.\n(If pings are normal but video buffers, ISP may be applying DPI throttling to streaming traffic.)` });
  };

  const downloadReport = () => {
    const uptime = stats.totalChecks > 0 ? ((stats.successChecks / stats.totalChecks) * 100).toFixed(1) + '%' : '0%';
    const csv = `Metric,Value\nISP,${ispInfo.isp}\nIP,${ispInfo.ip}\nUptime,${uptime}\nDisconnects,${stats.disconnects}\nPacket Loss,${metrics.packetLoss}\nDNS Speed,${metrics.dnsSpeed}\nDownload Speed,${metrics.dlSpeed} Mbps\nUpload Speed,${metrics.ulSpeed} Mbps`;
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `network_report_${Date.now()}.csv`;
    a.click();
  };

  const copyPythonCode = () => {
    const text = document.getElementById('python-script').value;
    navigator.clipboard.writeText(text);
    alert('Python script copied to clipboard!');
  };

  const uptime = stats.totalChecks > 0 ? ((stats.successChecks / stats.totalChecks) * 100).toFixed(1) + '%' : '0%';

  return (
    <main className="p-4 md:p-8 font-sans bg-slate-100 min-h-screen">
      <div className="max-w-7xl mx-auto">
        
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6 bg-white p-6 rounded-[2rem] shadow-sm border border-slate-200">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-indigo-600 rounded-2xl flex items-center justify-center text-white font-black text-lg">PRO</div>
                <div>
                    <h1 className="text-2xl font-bold text-slate-900 leading-none">Advanced Network Diagnostic Center</h1>
                    <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">ISP Quality & Speed Analysis</p>
                </div>
            </div>
            <div className="flex gap-2 items-center">
                <span className="text-[10px] font-bold text-indigo-500 bg-indigo-50 px-3 py-1 rounded-full uppercase tracking-tighter mr-2">{diagStatus}</span>
                <button disabled={isDiagRunning} onClick={runAdvancedDiagnostics} className={`px-5 py-2.5 bg-indigo-600 text-white rounded-xl font-bold text-xs shadow-lg transition-all ${isDiagRunning ? 'opacity-50' : 'hover:bg-indigo-700'}`}>START ADVANCED TEST</button>
                <button onClick={() => setIsMonitoring(!isMonitoring)} className={`px-4 py-2.5 text-white rounded-xl font-bold text-xs shadow-md ${isMonitoring ? 'bg-amber-500' : 'bg-green-600'}`}>{isMonitoring ? 'PAUSE' : 'START'}</button>
                <button onClick={downloadReport} className="px-4 py-2.5 bg-slate-900 text-white rounded-xl font-bold text-xs shadow-md">EXPORT CSV</button>
            </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-6 border-b border-slate-200 mb-6 overflow-x-auto custom-scrollbar">
            <button onClick={() => setActiveTab('dashboard')} className={`pb-3 text-sm font-bold border-b-2 transition-colors whitespace-nowrap ${activeTab === 'dashboard' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-400 hover:text-slate-800'}`}>Live Dashboard</button>
            <button onClick={() => setActiveTab('security')} className={`pb-3 text-sm font-bold border-b-2 transition-colors whitespace-nowrap ${activeTab === 'security' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-400 hover:text-slate-800'}`}>Security & Routing</button>
            <button onClick={() => setActiveTab('gaming')} className={`pb-3 text-sm font-bold border-b-2 transition-colors whitespace-nowrap ${activeTab === 'gaming' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-400 hover:text-slate-800'}`}>Gaming & Streaming</button>
            <button onClick={() => setActiveTab('toolkit')} className={`pb-3 text-sm font-bold border-b-2 transition-colors whitespace-nowrap ${activeTab === 'toolkit' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-400 hover:text-slate-800'}`}>Advanced Toolkit</button>
        </div>

        {/* Dashboard View */}
        {activeTab === 'dashboard' && (
          <div className="block space-y-6">
            <div className="grid-dashboard">
                <div className="col-span-12 lg:col-span-8 grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-gradient-to-br from-blue-500 to-indigo-600 p-6 rounded-[2rem] shadow-lg text-white flex flex-col justify-between">
                        <div>
                            <p className="text-xs font-bold opacity-75 uppercase tracking-wider mb-1 flex items-center gap-2">
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 14l-7 7m0 0l-7-7m7 7V3"></path></svg>
                                Download Speed
                            </p>
                            <div className="flex items-end gap-2 mt-2">
                                <h2 className="text-6xl font-black tracking-tighter">{metrics.dlSpeed}</h2>
                                <span className="text-lg font-semibold mb-2 opacity-75">Mbps</span>
                            </div>
                        </div>
                    </div>
                    <div className="bg-gradient-to-br from-purple-500 to-pink-600 p-6 rounded-[2rem] shadow-lg text-white flex flex-col justify-between">
                        <div>
                            <p className="text-xs font-bold opacity-75 uppercase tracking-wider mb-1 flex items-center gap-2">
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 10l7-7m0 0l7 7m-7-7v18"></path></svg>
                                Upload Speed
                            </p>
                            <div className="flex items-end gap-2 mt-2">
                                <h2 className="text-6xl font-black tracking-tighter">{metrics.ulSpeed}</h2>
                                <span className="text-lg font-semibold mb-2 opacity-75">Mbps</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div className="col-span-12 lg:col-span-4 flex flex-col gap-4">
                    <div className="bg-white p-5 rounded-[2rem] border border-slate-200 shadow-sm flex items-center justify-between">
                        <div>
                            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Bufferbloat Grade</p>
                            <h3 className={`text-4xl font-black ${metrics.bufferbloatColor}`}>{metrics.bufferbloatGrade}</h3>
                            <p className="text-xs text-slate-500 mt-1">{metrics.bufferbloatDetail}</p>
                        </div>
                        <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center border-4 border-slate-100">
                            <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                        </div>
                    </div>
                    <div className="bg-slate-900 p-5 rounded-[2rem] shadow-sm text-white relative overflow-hidden flex-1 flex flex-col justify-center">
                        <p className="text-[10px] font-bold opacity-50 uppercase tracking-widest mb-3 relative z-10">IP & Security Info</p>
                        <div className="space-y-3 relative z-10">
                            <div>
                                <p className="text-[9px] opacity-40 uppercase">Public IP</p>
                                <p className="text-sm font-mono font-bold text-green-400">{ispInfo.ip}</p>
                            </div>
                            <div>
                                <p className="text-[9px] opacity-40 uppercase">ISP / Provider</p>
                                <p className="text-xs font-bold truncate">
                                  {ispInfo.isp} 
                                  {ispInfo.asn && <a href={`https://bgp.he.net/${ispInfo.asn}`} target="_blank" rel="noreferrer" className="text-blue-400 hover:underline ml-1">({ispInfo.asn})</a>}
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="stat-card border-b-4 border-blue-500">
                    <p className="text-[10px] text-slate-400 font-bold uppercase mb-1">Ping (Avg)</p>
                    <h2 className="text-2xl font-bold text-slate-800">{metrics.avgPing}</h2>
                </div>
                <div className="stat-card border-b-4 border-orange-500">
                    <p className="text-[10px] text-slate-400 font-bold uppercase mb-1">Jitter (Stability)</p>
                    <h2 className="text-2xl font-bold text-slate-800">{metrics.jitter}</h2>
                </div>
                <div className="stat-card border-b-4 border-red-500">
                    <p className="text-[10px] text-slate-400 font-bold uppercase mb-1">Packet Loss</p>
                    <h2 className="text-2xl font-bold text-slate-800">{metrics.packetLoss}</h2>
                    <p className="text-[9px] text-slate-400 mt-1">{metrics.lossDetail}</p>
                </div>
                <div className="stat-card border-b-4 border-purple-500">
                    <p className="text-[10px] text-slate-400 font-bold uppercase mb-1">DNS Resolution</p>
                    <h2 className="text-2xl font-bold text-slate-800">{metrics.dnsSpeed}</h2>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
                <div className="lg:col-span-1 space-y-4">
                    <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm">
                        <h3 className="text-[10px] font-bold text-slate-400 uppercase mb-4 tracking-widest">Connection Stability</h3>
                        <div className="flex items-end gap-2">
                            <h2 className="text-3xl font-bold text-green-500 tracking-tighter">{uptime}</h2>
                            <span className="text-[9px] text-slate-400 font-bold mb-1 uppercase">Reliability</span>
                        </div>
                        <p className="text-[10px] text-slate-400 mt-2 font-bold">Total Disconnects: <span className="text-red-500">{stats.disconnects}</span></p>
                    </div>

                    <div className="bg-white p-5 rounded-[2rem] border border-slate-200 shadow-sm">
                        <h3 className="text-[10px] font-bold text-slate-400 uppercase mb-4 tracking-widest">Target Servers</h3>
                        <div className="space-y-2">
                            <input value={newTargetName} onChange={e=>setNewTargetName(e.target.value)} type="text" placeholder="Server Name" className="w-full px-3 py-2 text-xs bg-slate-50 border-none rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 transition-all font-bold text-slate-600" />
                            <input value={newTargetUrl} onChange={e=>setNewTargetUrl(e.target.value)} type="text" placeholder="URL (e.g. 1.1.1.1)" className="w-full px-3 py-2 text-xs bg-slate-50 border-none rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 transition-all font-bold text-slate-600" />
                            <button onClick={addTarget} className="w-full py-2 bg-indigo-50 text-indigo-600 text-[10px] font-bold rounded-xl hover:bg-indigo-100 transition-colors">ADD TARGET</button>
                        </div>
                        <div className="mt-4 max-h-32 overflow-y-auto custom-scrollbar">
                          {targets.map(t => <div key={t.id} className="text-[10px] bg-slate-50 p-1 rounded mb-1 border border-slate-100 font-bold text-slate-600 truncate">● {t.name}</div>)}
                        </div>
                    </div>

                    <div className="bg-white p-5 rounded-[2rem] border border-slate-200 shadow-sm">
                        <h3 className="text-[10px] font-bold text-slate-400 uppercase mb-4 tracking-widest">Live Logs</h3>
                        <div className="h-32 overflow-y-auto custom-scrollbar text-[10px]">
                            {logs.length === 0 && <p className="text-slate-400 italic text-center py-10 uppercase tracking-widest text-[9px]">No logs yet</p>}
                            {logs.map((l, i) => (
                              <div key={i} className={`p-2 rounded text-[10px] mb-1 border-l-2 ${l.type === 'error' ? 'bg-red-50 text-red-600 border-red-500' : 'bg-blue-50 text-blue-600 border-blue-500'}`}>
                                  <strong>[{l.time}]</strong> {l.msg}
                              </div>
                            ))}
                        </div>
                    </div>
                </div>

                <div className="lg:col-span-3 space-y-6">
                    <div className="bg-white p-6 rounded-[2.5rem] shadow-sm border border-slate-200">
                        <div className="flex items-center justify-between mb-6">
                            <h3 className="font-bold text-slate-800">Real-time Latency (Ping)</h3>
                        </div>
                        <div className="h-96">
                            <Line data={chartData} options={{ responsive: true, maintainAspectRatio: false, animation: { duration: 0 }, scales: { y: { beginAtZero: true }, x: { display: false } } }} />
                        </div>
                    </div>
                </div>
            </div>
          </div>
        )}

        {/* Security View */}
        {activeTab === 'security' && (
          <div className="block space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm">
                    <div className="flex items-center justify-between mb-4">
                        <div>
                            <h3 className="text-sm font-bold text-slate-800">VPN / IP Leak Test (WebRTC)</h3>
                            <p className="text-[10px] text-slate-500 mt-1">Checks if your real IP is leaking through WebRTC</p>
                        </div>
                        <button disabled={leakStatus.testing} onClick={runLeakTest} className="px-4 py-2 bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold hover:bg-indigo-100 transition-colors">{leakStatus.testing ? 'TESTING...' : 'TEST LEAK'}</button>
                    </div>
                    <div className="space-y-3">
                        <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex justify-between items-center">
                            <span className="text-xs font-bold text-slate-500">Public IP:</span>
                            <span className="text-xs font-mono font-bold text-slate-800">{ispInfo.ip}</span>
                        </div>
                        <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex justify-between items-center">
                            <span className="text-xs font-bold text-slate-500">WebRTC Leaked IPs:</span>
                            <span className="text-xs font-mono font-bold text-slate-800">{leakStatus.webrtcIps}</span>
                        </div>
                        <div className={`p-3 rounded-xl border text-xs font-bold text-center mt-3 ${leakStatus.colorClass}`}>
                          {leakStatus.msg}
                        </div>
                    </div>
                </div>

                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm">
                    <div className="flex items-center justify-between mb-4">
                        <div>
                            <h3 className="text-sm font-bold text-slate-800">DNS over HTTPS (DoH) Test</h3>
                            <p className="text-[10px] text-slate-500 mt-1">Verifies if encrypted DNS queries are working</p>
                        </div>
                        <button disabled={dohStatus.testing} onClick={runDoHTest} className="px-4 py-2 bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold hover:bg-indigo-100 transition-colors">{dohStatus.testing ? 'TESTING...' : 'TEST DOH'}</button>
                    </div>
                    <div className="p-4 bg-slate-900 text-white rounded-xl border border-slate-800 font-mono text-[10px] h-32 overflow-y-auto custom-scrollbar">
                        {dohStatus.logs.map((l, i) => <div key={i} dangerouslySetInnerHTML={{ __html: l }} />)}
                    </div>
                </div>

                {/* IPv6 Check */}
                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm lg:col-span-2">
                    <div className="flex items-center justify-between mb-4">
                        <div>
                            <h3 className="text-sm font-bold text-slate-800">IPv6 Connectivity Check</h3>
                            <p className="text-[10px] text-slate-500 mt-1">Verifies if your ISP has rolled out next-gen IP addresses (Dual Stack)</p>
                        </div>
                        <button disabled={ipv6Info.checking} onClick={testIPv6} className="px-4 py-2 bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold hover:bg-indigo-100 transition-colors">{ipv6Info.checking ? 'TESTING...' : 'TEST IPV6'}</button>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-xl border border-slate-100 flex items-center justify-between">
                        <div>
                            <p className="text-xs font-bold text-slate-500">IPv6 Address:</p>
                            <p className="text-sm font-mono font-bold text-slate-800 mt-1">{ipv6Info.ip}</p>
                        </div>
                        <div className={`px-3 py-1 rounded-full text-[10px] font-bold ${ipv6Info.supported ? 'bg-green-100 text-green-700' : 'bg-slate-200 text-slate-500'}`}>
                            {ipv6Info.supported ? 'SUPPORTED' : 'NOT SUPPORTED'}
                        </div>
                    </div>
                </div>
            </div>
            
            <div className="bg-indigo-50 border border-indigo-100 p-6 rounded-[2rem] shadow-sm flex items-center justify-between">
                <div>
                    <h3 className="text-sm font-bold text-indigo-900 mb-1">Advanced Routing & AS Path</h3>
                    <p className="text-xs text-indigo-700/70">Analyze how your ISP connects to the rest of the world. Check your Autonomous System details.</p>
                </div>
                <a href="https://bgp.he.net/" target="_blank" rel="noreferrer" className="px-5 py-2.5 bg-indigo-600 text-white rounded-xl font-bold text-xs shadow-lg hover:bg-indigo-700 transition-all whitespace-nowrap">OPEN BGP TOOL</a>
            </div>
          </div>
        )}

        {/* Gaming & Streaming View */}
        {activeTab === 'gaming' && (
          <div className="block space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                
                {/* Gaming Ping Matrix */}
                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between mb-4">
                            <div>
                                <h3 className="text-sm font-bold text-slate-800">Global Gaming Routing (Ping)</h3>
                                <p className="text-[10px] text-slate-500 mt-1">Check latency to popular regional game servers via AWS endpoints</p>
                            </div>
                            <button disabled={gamingPingTesting} onClick={runGamingPings} className="px-4 py-2 bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold hover:bg-indigo-100 transition-colors whitespace-nowrap">{gamingPingTesting ? 'TESTING...' : 'PING SERVERS'}</button>
                        </div>
                        <div className="grid grid-cols-2 gap-3 mt-4">
                            {gamingPings.map((gp, i) => (
                                <div key={i} className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                                    <p className="text-[10px] font-bold text-slate-500 mb-1">{gp.name}</p>
                                    <h4 className={`text-lg font-black ${gp.ping === '--' ? 'text-slate-300' : gp.ping === 'Failed' ? 'text-red-500' : parseInt(gp.ping) > 100 ? 'text-orange-500' : 'text-green-500'}`}>{gp.ping}</h4>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>

                {/* Streaming Throttling Test */}
                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between mb-4">
                            <div>
                                <h3 className="text-sm font-bold text-slate-800">Video Streaming Latency</h3>
                                <p className="text-[10px] text-slate-500 mt-1">Check connectivity to YouTube & Netflix CDNs</p>
                            </div>
                            <button disabled={streamingTest.testing} onClick={runStreamingTest} className="px-4 py-2 bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold hover:bg-indigo-100 transition-colors whitespace-nowrap">{streamingTest.testing ? 'TESTING...' : 'TEST VIDEO CDNs'}</button>
                        </div>
                        <div className="p-4 bg-slate-900 text-white rounded-xl border border-slate-800 font-mono text-[10px] mt-4 whitespace-pre-line leading-relaxed">
                            {'>'} {streamingTest.status}
                        </div>
                    </div>
                    <div className="mt-4 text-[10px] text-slate-500 bg-amber-50 p-3 rounded-xl border border-amber-100">
                        <strong>Pro Tip:</strong> True streaming throttling (Deep Packet Inspection) can sometimes only be verified by comparing a <a href="https://fast.com" target="_blank" rel="noreferrer" className="text-amber-600 underline font-bold">Fast.com</a> speed test (Netflix CDN) with your regular Speedtest.net results. If Fast.com is significantly slower, your ISP is deliberately throttling video!
                    </div>
                </div>

            </div>
          </div>
        )}

        {/* Toolkit View */}
        {activeTab === 'toolkit' && (
          <div className="block space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mb-4">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                        </div>
                        <h3 className="text-lg font-bold text-slate-800 mb-2">Wireshark & Packet Capture</h3>
                        <p className="text-xs text-slate-500 leading-relaxed">Capture all incoming and outgoing network traffic at the interface level to debug deep packet issues.</p>
                    </div>
                    <div className="mt-4 pt-4 border-t border-slate-100">
                        <a href="https://www.wireshark.org/download.html" target="_blank" rel="noreferrer" className="text-blue-600 text-xs font-bold flex items-center gap-1 hover:underline">Download Wireshark <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"></path></svg></a>
                    </div>
                </div>

                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="w-12 h-12 bg-green-50 text-green-600 rounded-2xl flex items-center justify-center mb-4">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"></path></svg>
                        </div>
                        <h3 className="text-lg font-bold text-slate-800 mb-2">iPerf3 Bandwidth Test</h3>
                        <p className="text-xs text-slate-500 leading-relaxed">Measure maximum achievable bandwidth on IP networks. Requires a server and client.</p>
                        <div className="bg-slate-900 p-2 rounded text-[10px] text-green-400 font-mono mt-2 overflow-x-auto">
                            iperf3 -c ping.online.net
                        </div>
                    </div>
                </div>

                <div className="bg-white p-6 rounded-[2rem] border border-slate-200 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="w-12 h-12 bg-purple-50 text-purple-600 rounded-2xl flex items-center justify-center mb-4">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7"></path></svg>
                        </div>
                        <h3 className="text-lg font-bold text-slate-800 mb-2">MTR (My Traceroute)</h3>
                        <p className="text-xs text-slate-500 leading-relaxed">Combines ping and traceroute. Essential for finding routing loops and packet loss hops.</p>
                        <div className="bg-slate-900 p-2 rounded text-[10px] text-purple-400 font-mono mt-2 overflow-x-auto">
                            mtr 1.1.1.1
                        </div>
                    </div>
                </div>

                <div className="bg-slate-900 p-6 rounded-[2rem] shadow-sm flex flex-col justify-between lg:col-span-3 text-white border border-slate-800">
                    <div className="flex flex-col md:flex-row gap-6">
                        <div className="flex-1">
                            <div className="w-12 h-12 bg-indigo-500/20 text-indigo-400 rounded-2xl flex items-center justify-center mb-4">
                                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"></path></svg>
                            </div>
                            <h3 className="text-lg font-bold mb-2">Python Automated Monitoring</h3>
                            <p className="text-xs text-slate-400 leading-relaxed mb-4">Run this on a Raspberry Pi or always-on PC to automatically test speed every hour and send results to Telegram if it drops below a threshold.</p>
                            <button onClick={copyPythonCode} className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-colors">COPY SCRIPT</button>
                        </div>
                        <div className="flex-[2]">
                            <textarea id="python-script" readOnly className="w-full h-48 bg-[#0f172a] text-[#38bdf8] p-4 rounded-xl text-[10px] font-mono border border-slate-700 outline-none resize-none" defaultValue={`import speedtest\nimport requests\nimport time\n\n# Settings\nMIN_DL_SPEED = 50 # Mbps\nTELEGRAM_BOT_TOKEN = "YOUR_BOT_TOKEN"\nTELEGRAM_CHAT_ID = "YOUR_CHAT_ID"\n\ndef send_alert(msg):\n    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"\n    requests.post(url, data={"chat_id": TELEGRAM_CHAT_ID, "text": msg})\n\nwhile True:\n    try:\n        st = speedtest.Speedtest()\n        st.get_best_server()\n        dl = st.download() / 10**6\n        ul = st.upload() / 10**6\n        ping = st.results.ping\n        \n        if dl < MIN_DL_SPEED:\n            send_alert(f"⚠️ Speed Alert!\\nDL: {dl:.2f} Mbps\\nUL: {ul:.2f} Mbps\\nPing: {ping} ms")\n    except Exception as e:\n        print("Error:", e)\n    \n    time.sleep(3600) # Wait 1 hour`}></textarea>
                        </div>
                    </div>
                </div>
            </div>
          </div>
        )}
        
      </div>
    </main>
  );
}
