
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, Modality } from '@google/genai';
import { motion, AnimatePresence } from 'motion/react';
import { Mic, MicOff, StopCircle, Play, RotateCcw, MessageSquare, Volume2, Globe } from 'lucide-react';
import { decode, encode, decodeAudioData, floatTo16BitPCM } from '../services/audioUtils';
import { getSystemInstruction } from '../constants';
import { Language } from '../types';
import { TRANSLATIONS } from '../translations';

interface VoiceAssistantProps {
  language: Language;
}

const VoiceAssistant: React.FC<VoiceAssistantProps> = ({ language }) => {
  const t = TRANSLATIONS[language.code]?.voice_assistant || TRANSLATIONS.en.voice_assistant;
  const [isActive, setIsActive] = useState(false);
  const [transcription, setTranscription] = useState<{ role: string, text: string }[]>([]);
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<any>(null);
  const inputAudioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);

  const stopSession = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current = null;
    }
    if (workletNodeRef.current) {
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }
    if (inputAudioContextRef.current) {
      inputAudioContextRef.current.close();
      inputAudioContextRef.current = null;
    }
    if (outputAudioContextRef.current) {
      outputAudioContextRef.current.close();
      outputAudioContextRef.current = null;
    }
    sourcesRef.current.forEach(source => {
      try { source.stop(); } catch (e) {}
    });
    sourcesRef.current.clear();
    setIsActive(false);
    setIsConnecting(false);
  }, []);

  const startSession = async () => {
    try {
      setIsConnecting(true);
      setError(null);
      
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });
      
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      inputAudioContextRef.current = inputCtx;
      outputAudioContextRef.current = outputCtx;

      // Create AudioWorklet for PCM capture
      const workletCode = `
        class PCMProcessor extends AudioWorkletProcessor {
          process(inputs) {
            const input = inputs[0];
            if (input.length > 0) {
              const floatData = input[0];
              this.port.postMessage(floatData);
            }
            return true;
          }
        }
        registerProcessor('pcm-processor', PCMProcessor);
      `;
      const blob = new Blob([workletCode], { type: 'application/javascript' });
      const workletUrl = URL.createObjectURL(blob);
      await inputCtx.audioWorklet.addModule(workletUrl);

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        callbacks: {
          onopen: () => {
            setIsActive(true);
            setIsConnecting(false);
            const source = inputCtx.createMediaStreamSource(stream);
            const workletNode = new AudioWorkletNode(inputCtx, 'pcm-processor');
            workletNodeRef.current = workletNode;

            workletNode.port.onmessage = (e) => {
              const floatData = e.data;
              const pcmData = floatTo16BitPCM(floatData);
              const pcmBlob = {
                data: encode(pcmData),
                mimeType: 'audio/pcm;rate=16000',
              };
              sessionPromise.then(session => {
                if (session) session.sendRealtimeInput({ media: pcmBlob });
              });
            };

            source.connect(workletNode);
            workletNode.connect(inputCtx.destination);
          },
          onmessage: async (message) => {
            const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (base64Audio) {
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, outputCtx.currentTime);
              const audioBuffer = await decodeAudioData(decode(base64Audio), outputCtx, 24000, 1);
              const source = outputCtx.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(outputCtx.destination);
              source.addEventListener('ended', () => {
                sourcesRef.current.delete(source);
              });
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
            }

            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => {
                try { s.stop(); } catch (e) {}
              });
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }

            if (message.serverContent?.modelTurn?.parts[0]?.text) {
              const text = message.serverContent.modelTurn.parts[0].text;
              setTranscription(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'AI') {
                  const updated = [...prev];
                  updated[updated.length - 1] = { ...last, text: last.text + text };
                  return updated;
                }
                return [...prev, { role: 'AI', text }];
              });
            }
            
            if (message.serverContent?.outputTranscription) {
              const text = message.serverContent.outputTranscription.text;
              setTranscription(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'AI') {
                  // If it's the exact same text, skip (sometimes duplicates happen)
                  if (last.text.endsWith(text)) return prev;
                  const updated = [...prev];
                  updated[updated.length - 1] = { ...last, text: last.text + (last.text ? ' ' : '') + text };
                  return updated;
                }
                return [...prev, { role: 'AI', text }];
              });
            }
            if (message.serverContent?.inputTranscription) {
              const text = message.serverContent.inputTranscription.text;
              setTranscription(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'You') {
                  const updated = [...prev];
                  updated[updated.length - 1] = { ...last, text: last.text + (last.text ? ' ' : '') + text };
                  return updated;
                }
                return [...prev, { role: 'You', text }];
              });
            }
          },
          onerror: (e) => {
            console.error('Session error', e);
            setError(t.connLost);
            stopSession();
          },
          onclose: () => {
            stopSession();
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: getSystemInstruction(language.name),
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } }
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {}
        }
      });

      sessionRef.current = await sessionPromise;
    } catch (err) {
      console.error('Failed to start session', err);
      setError(t.error);
      setIsConnecting(false);
    }
  };

  useEffect(() => {
    return () => stopSession();
  }, [stopSession]);

  return (
    <motion.div 
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col items-center justify-center p-8 bg-white rounded-[2.5rem] shadow-2xl border border-blue-100 max-w-3xl mx-auto min-h-[500px]"
    >
      <div className="relative mb-10">
        <AnimatePresence>
          {isActive && (
            <motion.div 
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1.5, opacity: 0.1 }}
              exit={{ scale: 0.8, opacity: 0 }}
              transition={{ repeat: Infinity, duration: 2, ease: "easeOut" }}
              className="absolute inset-0 bg-blue-500 rounded-full"
            />
          )}
        </AnimatePresence>
        <div className={`w-32 h-32 rounded-full flex items-center justify-center relative z-10 transition-all duration-500 ${isActive ? 'bg-orange-500 shadow-[0_0_30px_rgba(249,115,22,0.4)]' : 'bg-blue-50'}`}>
          {isActive ? (
            <Volume2 className="w-12 h-12 text-white animate-pulse" />
          ) : (
            <Mic className="w-12 h-12 text-blue-600" />
          )}
        </div>
      </div>

      <div className="text-center mb-10">
        <div className="flex items-center justify-center gap-2 mb-2 text-blue-600">
          <Globe className="w-4 h-4" />
          <span className="text-xs font-bold uppercase tracking-widest">{language.nativeName}</span>
        </div>
        <h2 className="text-3xl font-bold text-slate-900 mb-3">
          {isActive ? t.listening : t.speak}
        </h2>
        <p className="text-slate-500 text-lg max-w-md mx-auto leading-relaxed">
          {isActive ? t.listening : `${t.start} (${language.nativeName})`}
        </p>
      </div>

      {error && (
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="bg-red-50 text-red-600 p-4 rounded-2xl mb-6 text-sm flex items-center gap-3 border border-red-100"
        >
          <StopCircle className="w-5 h-5" />
          {error}
        </motion.div>
      )}

      <div className="flex gap-4 w-full max-w-md">
        <button
          onClick={isActive ? stopSession : startSession}
          disabled={isConnecting}
          className={`flex-1 py-5 rounded-[1.5rem] font-bold text-xl shadow-xl transition-all flex items-center justify-center gap-3 active:scale-95 ${
            isActive 
              ? 'bg-red-500 hover:bg-red-600 text-white' 
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          {isConnecting ? (
            <>
              <RotateCcw className="w-6 h-6 animate-spin" />
              <span>{t.connecting}</span>
            </>
          ) : isActive ? (
            <>
              <MicOff className="w-6 h-6" />
              <span>{t.stop}</span>
            </>
          ) : (
            <>
              <Play className="w-6 h-6" />
              <span>{t.start}</span>
            </>
          )}
        </button>
      </div>

      <div className="mt-12 w-full">
        <div className="flex justify-between items-center mb-4 px-2">
          <div className="flex items-center gap-2 text-slate-400">
            <MessageSquare className="w-4 h-4" />
            <h3 className="text-xs font-bold uppercase tracking-widest">{t.history}</h3>
          </div>
          <button 
            onClick={() => setTranscription([])}
            className="text-xs font-bold text-blue-600 hover:text-blue-800 transition-colors"
          >
            {t.clear.toUpperCase()}
          </button>
        </div>
        
        <div className="bg-slate-50 rounded-[2rem] p-6 h-64 overflow-y-auto border border-slate-100 custom-scrollbar">
          {transcription.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-300 gap-3">
              <MessageSquare className="w-8 h-8 opacity-20" />
              <p className="italic text-sm">{t.noHistory}</p>
            </div>
          ) : (
            <div className="space-y-4">
              {transcription.map((line, idx) => (
                <motion.div 
                  initial={{ opacity: 0, x: line.role === 'You' ? 10 : -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  key={idx} 
                  className={`flex flex-col ${line.role === 'You' ? 'items-end' : 'items-start'}`}
                >
                  <span className="text-[10px] font-bold text-slate-400 mb-1 uppercase tracking-tighter">
                    {line.role === 'You' ? 'You' : 'AI'}
                  </span>
                  <div className={`max-w-[85%] p-4 rounded-2xl text-sm leading-relaxed shadow-sm whitespace-pre-wrap ${
                    line.role === 'You' 
                      ? 'bg-blue-600 text-white rounded-tr-none' 
                      : 'bg-white text-slate-800 border border-slate-100 rounded-tl-none'
                  }`}>
                    {line.text}
                  </div>
                </motion.div>
              ))}
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
};

export default VoiceAssistant;
