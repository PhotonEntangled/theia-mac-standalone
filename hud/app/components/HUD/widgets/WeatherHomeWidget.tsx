'use client';
import { useState, useEffect } from 'react';
import { LOCATION_CHANGED, resolveLocation } from '../../../lib/location';

interface WeatherData {
  temp: number; condition: string; icon: string;
  city: string; wind: number; hi: number | null; lo: number | null;
}

export function WeatherHomeWidget() {
  const [data, setData] = useState<WeatherData | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const load = async () => {
      setError('');
      const place = await resolveLocation();
      if (!alive) return;
      if (!place) { setData(null); setError('Set your location in Settings to see the weather'); return; }
      try {
        const res = await fetch(`/api/weather?lat=${place.lat}&lon=${place.lon}`);
        if (!alive) return;
        if (!res.ok) { setError('Could not load weather'); return; }
        const w = (await res.json()) as WeatherData;
        // The place the user named reads better than "Unknown" when the name look-up had nothing.
        setData({ ...w, city: w.city && w.city !== 'Unknown' ? w.city : place.label ?? '' });
      } catch {
        if (alive) setError('Weather unavailable');
      }
    };
    void load();
    const again = () => void load();
    window.addEventListener(LOCATION_CHANGED, again);
    // Weather goes stale; look again every twenty minutes while the widget is open.
    const timer = window.setInterval(again, 20 * 60_000);
    return () => { alive = false; window.removeEventListener(LOCATION_CHANGED, again); window.clearInterval(timer); };
  }, []);

  if (error) return <div className="flex-1 flex items-center justify-center px-3 text-center"><p className="font-mono text-[10px] text-white/40">{error}</p></div>;
  if (!data)  return <div className="flex-1 flex items-center justify-center"><div className="w-5 h-5 rounded-full border border-cyan-400/40 border-t-cyan-400 animate-spin" /></div>;

  return (
    <div className="flex items-center gap-4 px-1">
      <img src={data.icon} alt={data.condition} className="w-14 h-14 object-contain shrink-0"
        onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
      <div className="flex-1">
        <div className="font-mono text-3xl font-bold text-white leading-none">{Math.round(data.temp)}°</div>
        <div className="font-mono text-xs text-white/70 mt-0.5">{data.condition}</div>
        <div className="font-mono text-[10px] text-white/40 mt-0.5">{data.city}</div>
        <div className="flex gap-3 mt-1.5">
          <span className="font-mono text-[10px] text-white/50">💨 {data.wind} mph</span>
          <span className="font-mono text-[10px] text-white/50">H {data.hi == null ? '–' : Math.round(data.hi)}°</span>
          <span className="font-mono text-[10px] text-white/50">L {data.lo == null ? '–' : Math.round(data.lo)}°</span>
        </div>
      </div>
    </div>
  );
}
