// Realistic example MCP tool arguments for every Canvas visual type (and variants).
// Shape: SAMPLES[name] = { tool: 'canvas_*', args: {...} } -- exactly what an agent would send.
// canvas-hub and the e2e test push these through the public MCP endpoint; preview.mjs renders them.
import { encodePngGray } from '../../glassimg.mjs';

// A small line-art picture (sun over two hills) as a data: URL, drawn procedurally (no files).
function lineArtDataUrl() {
  const w = 240, h = 150, px = new Uint8Array(w * h);
  const set = (x, y, v) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = Math.max(px[y * w + x], v); };
  const disc = (cx, cy, r, v) => { for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) set(cx + x, cy + y, v); };
  for (let a = 0; a < Math.PI * 2; a += 0.01) { for (let t = 0; t < 3; t++) set(170 + Math.cos(a) * (22 + t), 48 + Math.sin(a) * (22 + t), 255); }
  for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; for (let r = 30; r < 40; r++) disc(170 + Math.cos(a) * r, 48 + Math.sin(a) * r, 1, 255); }
  for (let x = 0; x < w; x++) {
    const y1 = 112 - 34 * Math.exp(-((x - 70) ** 2) / 2200), y2 = 124 - 22 * Math.exp(-((x - 170) ** 2) / 1800);
    disc(x, y1, 1, 255); disc(x, y2, 1, 160);
    for (let y = Math.ceil(y1) + 3; y < h; y++) if ((x + y) % 4 === 0 && y < y2 - 2) set(x, y, 120);
  }
  for (let x = 0; x < w; x++) for (let t = 0; t < 2; t++) set(x, 146 + t, 200);
  return 'data:image/png;base64,' + encodePngGray(px, w, h).toString('base64');
}

export const SAMPLES = {
  card_icon: { tool: 'canvas_card', args: { title: 'Dentist', icon: 'calendar', body: 'Leave in 10 minutes. Traffic is light.', footer: '3:30 PM · Dr. Example · 12 Sample St' } },
  card_text: { tool: 'canvas_card', args: { title: 'Build finished', icon: 'code', body: 'g2-bridge 0.4.2 built cleanly in 41 s. 212 tests passed, 0 failed. The launchd service was restarted and the hub answered its health check on the first try.', footer: 'Mac mini · just now' } },
  card_long: { tool: 'canvas_card', args: { title: 'Session notes', icon: 'music', body: 'Tonight\'s jam in Live: the Rhodes loop in D minor works best at 92 BPM, slower than the demo. Keep the tape delay on the second bar only; on every bar it turns to mush.\n\nDrums: the Moog DFAM pattern from Sunday is still the strongest groove. Record it dry and add the spring reverb in the mix, not on the way in. The kick needs a high-pass around 35 Hz so the bass synth has room.\n\nArrangement idea: intro with only the pad and the vinyl crackle for sixteen bars, bring the Rhodes in on bar seventeen, drop everything but the bass at the two-minute mark, then return with the full groove and a new countermelody on the Prophet. End on the pad alone, the way it started.\n\nTo do before Saturday: bounce stems, label the scenes, back up the project to the MacBook, and send Maya the rough mix.', footer: 'Studio · Mac mini · 11:48 PM' } },
  image_url: { tool: 'canvas_image', args: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/Fronalpstock_big.jpg/960px-Fronalpstock_big.jpg', title: 'Fronalpstock', caption: 'View over Lake Lucerne, Switzerland', fit: 'contain', mode: 'photo' } },
  image_full: { tool: 'canvas_image', args: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/Fronalpstock_big.jpg/960px-Fronalpstock_big.jpg', fit: 'cover', mode: 'photo' } },
  image_portrait: { tool: 'canvas_image', args: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Tour_Eiffel_Wikimedia_Commons.jpg/500px-Tour_Eiffel_Wikimedia_Commons.jpg', title: 'Eiffel Tower', caption: '330 m, finished in 1889 for the World\'s Fair', fit: 'contain', mode: 'photo' } },
  image_data: { tool: 'canvas_image', args: { source: lineArtDataUrl(), title: 'Sketch', caption: 'Line art sent as a data: URL', fit: 'contain', mode: 'flat' } },
  chart_bar: { tool: 'canvas_chart', args: { title: 'Solar this week', chart: 'bar', unit: 'kWh', series: [{ name: 'This week', values: [18.2, 22.5, 9.4, 25.1, 27.8, 24.0, 12.3], labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] }], caption: 'Wednesday was overcast. Best day: Friday.' } },
  chart_bar2: { tool: 'canvas_chart', args: { title: 'Steps vs goal', chart: 'bar', series: [{ name: 'Steps (k)', values: [6.2, 8.1, 10.4, 7.7, 11.9], labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] }, { name: 'Goal (k)', values: [8, 8, 8, 8, 8] }] } },
  chart_line: { tool: 'canvas_chart', args: { title: 'Living room temperature', chart: 'line', unit: '°F', series: [{ name: 'Today', values: [64, 63.5, 63, 63.2, 65, 67.5, 69, 70.2, 71, 70.4, 69.8, 68.9], labels: ['6 AM', '7', '8', '9', '10', '11', 'Noon', '1', '2', '3', '4', '5 PM'] }], caption: 'Heating came on at 9:40.' } },
  chart_spark: { tool: 'canvas_chart', args: { title: 'Bitcoin price, 24 h', chart: 'sparkline', unit: 'USD', series: [{ values: [97100, 97450, 96900, 96500, 96800, 97900, 98400, 98100, 98900, 99300, 99050, 99800, 100400, 100150, 100900] }] } },
  chart_table: { tool: 'canvas_chart', args: { title: 'Running splits', chart: 'table', unit: 'min', series: [{ name: 'Pace', values: [8.4, 8.2, 8.1, 7.9, 8.0, 7.7, 7.5, 7.6], labels: ['Mile 1', 'Mile 2', 'Mile 3', 'Mile 4', 'Mile 5', 'Mile 6', 'Mile 7', 'Mile 8'] }, { name: 'Heart', values: [142, 148, 151, 155, 156, 160, 164, 166] }], caption: 'Negative split: second half 31 s faster.' } },
  list_checks: { tool: 'canvas_list', args: { title: 'Groceries', icon: 'cart', items: [{ text: 'Oat milk', checked: true }, { text: 'Bananas', checked: true }, { text: 'Sourdough loaf' }, { text: 'Coffee beans', checked: false }, { text: 'Eggs (dozen)' }, { text: 'Spinach', checked: true }, { text: 'Parmesan' }] } },
  list_values: { tool: 'canvas_list', args: { title: 'House right now', icon: 'home', items: [{ text: 'Living room', value: '70°F' }, { text: 'Bedroom', value: '66°F' }, { text: 'Lights on', value: '9' }, { text: 'Front door', value: 'Locked' }, { text: 'Garage', value: 'Closed' }, { text: 'Washer', value: '12 min left' }] } },
  list_grid: { tool: 'canvas_list', args: { title: 'Studio', icon: 'music', items: [{ text: 'Tempo', value: '92 BPM' }, { text: 'Key', value: 'D minor' }, { text: 'Tracks armed', value: '3' }, { text: 'CPU', value: '41%' }] } },
  list_plain: { tool: 'canvas_list', args: { title: 'Ideas for Saturday', icon: 'star', items: [{ text: 'Farmers market' }, { text: 'Bike the river trail' }, { text: 'Finish the Ableton track with the Rhodes loop' }, { text: 'Call home' }] } },
  number_delta: { tool: 'canvas_number', args: { value: '27.8', unit: 'kWh', label: 'Solar today', delta: '+12% vs yesterday', trend: 'up', spark: [3, 5, 9, 14, 19, 23, 26, 27.8], caption: 'Battery 94% · exporting 2.1 kW' } },
  number_plain: { tool: 'canvas_number', args: { value: '8:42', label: 'Next train', caption: 'Line 3 · platform 2 · on time' } },
  status_ok: { tool: 'canvas_status', args: { state: 'ok', title: 'Backup complete', detail: '1.2 TB copied to the NAS in 3 h 12 min. Next run tonight at 2:00.' } },
  status_warn: { tool: 'canvas_status', args: { state: 'warn', title: 'Claude needs your OK', detail: 'Waiting on a permission prompt on the Mac mini.' } },
  status_busy: { tool: 'canvas_status', args: { state: 'busy', title: 'Deploying Canvas', detail: 'Step 3 of 5', steps: [{ text: 'Build renderer', state: 'done' }, { text: 'Run unit tests', state: 'done' }, { text: 'Restart hub on the Mac mini', state: 'active' }, { text: 'Verify in the simulator', state: 'todo' }, { text: 'Push sample views', state: 'todo' }] } },
  status_error: { tool: 'canvas_status', args: { state: 'error', title: 'Print failed', detail: 'Bambu X1C: filament runout on AMS slot 2 at layer 148 of 260.' } },
  status_info: { tool: 'canvas_status', args: { state: 'info', title: 'Quiet hours until 7 AM' } },
  image_edge: { tool: 'canvas_image', args: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/Fronalpstock_big.jpg/960px-Fronalpstock_big.jpg', title: 'Fronalpstock', caption: 'Edge mode: line art', fit: 'contain', mode: 'edge' } },
  image_portrait_edge: { tool: 'canvas_image', args: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Tour_Eiffel_Wikimedia_Commons.jpg/500px-Tour_Eiffel_Wikimedia_Commons.jpg', title: 'Eiffel Tower', caption: 'Edge mode keeps the lattice and drops the sky', fit: 'contain', mode: 'edge' } },
  card_header: { tool: 'canvas_card', args: { header: 'Reminder', title: 'Pick up Sam', body: 'The train gets in at 6:12 PM, platform 1.' } },
  deck_3: { tool: 'canvas_deck', args: { title: 'Morning brief', pages: [
    { kind: 'card', icon: 'sun', title: 'Weather', body: '58°F and clear, high of 71. Light wind from the west. No rain this week.' },
    { kind: 'list', icon: 'calendar', title: 'Today', items: [{ text: '9:30 Standup', value: '15 min' }, { text: '11:00 Dentist', value: 'Dr. Example' }, { text: '2:00 Studio session', value: '3 h' }, { text: '7:00 Dinner', value: 'Booked' }] },
    { kind: 'number', value: '3', label: 'Unread messages', caption: '3 people' },
  ] } },
};
