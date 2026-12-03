/** Only request the official IFrame API on the first visit to the screening area. */
export interface WorshipVideo {
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  playVideo(): void;
  pauseVideo(): void;
  loadVideoById(options: { videoId: string; startSeconds: number }): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  seekTo(time: number, allowSeekAhead: boolean): void;
  destroy(): void;
}

interface PlayerOptions {
  events: {
    onReady: (event: { target: WorshipVideo }) => void;
    onStateChange: (event: { data: number }) => void;
    onAutoplayBlocked: () => void;
    onError: () => void;
  };
}
type Player = new (iframe: HTMLIFrameElement, options: PlayerOptions) => WorshipVideo;
const youtube = window as Window & { YT?: { Player?: Player }; onYouTubeIframeAPIReady?: () => void };
let loading: Promise<Player> | undefined;

export function loadWorshipPlayer(): Promise<Player> {
  if (youtube.YT?.Player) return Promise.resolve(youtube.YT.Player);
  if (!loading) {
    loading = new Promise<Player>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      const finish = (result?: Player) => {
        window.clearTimeout(timer);
        script.onerror = null;
        delete youtube.onYouTubeIframeAPIReady;
        if (result) resolve(result);
        else {
          script.remove();
          loading = undefined;
          reject(new Error('YouTube에 연결하지 못했어요.'));
        }
      };
      const timer = window.setTimeout(() => finish(), 15000);
      youtube.onYouTubeIframeAPIReady = () => finish(youtube.YT?.Player);
      script.onerror = () => finish();
      document.head.append(script);
    });
  }
  return loading;
}

export function worshipIframe(videoId: string, start: number) {
  const iframe = document.createElement('iframe');
  const url = new URL('https://www.youtube-nocookie.com/embed/' + encodeURIComponent(videoId));
  url.search = new URLSearchParams({
    enablejsapi: '1', playsinline: '1', origin: location.origin, start: String(Math.floor(start)),
  }).toString();
  iframe.title = '모닥불 옆 찬양 상영';
  iframe.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.src = url.href;
  return iframe;
}
