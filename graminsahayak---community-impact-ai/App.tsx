
import React, { useState } from 'react';
import Layout from './components/Layout';
import Home from './components/Home';
import VoiceAssistant from './components/VoiceAssistant';
import ChatAssistant from './components/ChatAssistant';
import SchemeBrowser from './components/SchemeBrowser';
import Dashboard from './components/Dashboard';
import { AppSection, Language } from './types';
import { LANGUAGES } from './constants';

const App: React.FC = () => {
  const [activeSection, setActiveSection] = useState<AppSection>(AppSection.HOME);
  const [currentLanguage, setCurrentLanguage] = useState<Language>(LANGUAGES[0]);
  const [initialChatPrompt, setInitialChatPrompt] = useState<string | null>(null);

  const renderContent = () => {
    switch (activeSection) {
      case AppSection.HOME:
        return <Home setActiveSection={setActiveSection} language={currentLanguage} />;
      case AppSection.VOICE:
        return <VoiceAssistant language={currentLanguage} />;
      case AppSection.CHAT:
        return (
          <ChatAssistant 
            language={currentLanguage} 
            initialPrompt={initialChatPrompt} 
            clearInitialPrompt={() => setInitialChatPrompt(null)} 
          />
        );
      case AppSection.SCHEMES:
        return (
          <SchemeBrowser 
            language={currentLanguage} 
            setActiveSection={setActiveSection}
            setInitialChatPrompt={setInitialChatPrompt}
          />
        );
      case AppSection.DASHBOARD:
        return <Dashboard language={currentLanguage} />;
      default:
        return <Home setActiveSection={setActiveSection} language={currentLanguage} />;
    }
  };

  return (
    <Layout 
      activeSection={activeSection} 
      setActiveSection={setActiveSection}
      currentLanguage={currentLanguage}
      setCurrentLanguage={setCurrentLanguage}
    >
      {renderContent()}
    </Layout>
  );
};

export default App;
