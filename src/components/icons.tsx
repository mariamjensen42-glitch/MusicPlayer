import {
  House,
  Search,
  Library,
  Folder,
  Music4,
  Plus,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Volume2,
  Trash2,
  AudioLines,
  ListMusic,
  List,
} from "lucide-react";

// Spotify-style logo — custom SVG
export const IconLogo = (
  <svg viewBox="0 0 24 24" width="30" height="30" fill="#1DB954">
    <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.5 17.314c-.237.393-.743.518-1.134.279-3.104-1.896-7.012-2.325-11.616-1.274-.444.101-.888-.174-.989-.617-.101-.443.174-.888.617-.989 5.038-1.151 9.35-.659 12.843 1.486.391.239.516.745.279 1.115zm1.466-3.13c-.296.464-.902.602-1.367.306-3.554-2.183-8.976-2.815-13.184-1.54-.513.155-1.05-.134-1.206-.647-.155-.513.134-1.05.647-1.206 4.736-1.43 10.657-.732 14.706 1.799.464.296.602.903.306 1.367zm.126-3.255C14.888 8.587 8.784 8.331 4.774 9.58c-.596.181-1.226-.156-1.407-.752-.181-.596.156-1.226.752-1.407 4.534-1.375 11.304-1.073 15.672 1.734.513.296.695.909.398 1.422-.296.513-.909.695-1.421.398z" />
  </svg>
);

export const IconHome      = <House size={24} />;
export const IconSearch    = <Search size={24} />;
export const IconLibrary   = <Library size={24} />;
export const IconFolder    = <Folder size={24} />;
export const IconNote      = <Music4 size={18} />;
export const IconPlus      = <Plus size={16} />;
export const IconPlay      = <Play size={24} fill="currentColor" />;
export const IconPause     = <Pause size={24} fill="currentColor" />;
export const IconPlaySm    = <Play size={18} fill="currentColor" />;
export const IconPauseSm   = <Pause size={18} fill="currentColor" />;
export const IconPrev      = <SkipBack size={22} fill="currentColor" />;
export const IconNext      = <SkipForward size={22} fill="currentColor" />;
export const IconShuffle   = <Shuffle size={20} />;
export const IconRepeat    = <Repeat size={20} />;
export const IconRepeatOne = <Repeat1 size={20} />;
export const IconVolume    = <Volume2 size={20} />;
export const IconTrash     = <Trash2 size={15} />;
export const IconBars      = <AudioLines size={16} color="#1DB954" />;
export const IconQueue     = <ListMusic size={20} />;
export const IconList      = <List size={22} />;
export const IconPlayAll   = <Play size={15} fill="currentColor" />;
