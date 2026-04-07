document.addEventListener('DOMContentLoaded', () => {
    // State & Constants
    let hfApiKey = localStorage.getItem('hf_api_key') || '';
    let hfChatHistory = [];
    const HF_MODEL = 'openai/gpt-oss-120b';
    const HF_API_BASE = 'https://router.huggingface.co/v1/chat/completions';
    const FLUX_MODEL = 'black-forest-labs/FLUX.1-schnell';
    const FLUX_API_URL = `https://router.huggingface.co/hf-inference/models/${FLUX_MODEL}`;

    // Supabase Initialization
    let supabaseClient = null;
    fetch('.env')
        .then(res => res.ok ? res.text() : Promise.reject("File not found or blocked by CORS"))
        .then(text => {
            const env = {};
            text.split('\n').forEach(line => {
                const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
                if (match) env[match[1]] = match[2].replace(/^['"](.*)['"]$/, '$1').trim();
            });
            if (window.supabase && env.SUPABASE_URL && env.SUPABASE_ANON_KEY) {
                supabaseClient = window.supabase.createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY);
                console.log("Supabase connected via .env!");
                loadChatHistory();
            }
        })
        .catch(err => console.warn("Could not load .env. Note: you must run via an HTTP server (e.g., npx serve) for fetch to work locally.", err));

    // Initialization
    if (hfApiKey) {
        document.getElementById('hf-api-key').value = hfApiKey;
    }

    if (typeof marked !== 'undefined') {
        marked.setOptions({
            breaks: true,
            gfm: true
        });
    }

    // Toast Notification System
    const toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);

    function showNotification(message, type) {
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.textContent = message;
        toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    }

    // Sidebar Navigation Logic
    const navItems = document.querySelectorAll('.nav-item');
    const viewContainers = document.querySelectorAll('.view-container');

    navItems.forEach(item => {
        item.addEventListener('click', () => {
            navItems.forEach(n => n.classList.remove('active'));
            item.classList.add('active');

            const targetId = item.getAttribute('data-target');
            viewContainers.forEach(view => {
                if (view.id === targetId) {
                    view.classList.remove('hidden');
                    view.classList.add('active');
                } else {
                    view.classList.add('hidden');
                    view.classList.remove('active');
                }
            });
        });
    });

    // HF Key Save Logic
    document.getElementById('save-hf-key').addEventListener('click', () => {
        const key = document.getElementById('hf-api-key').value.trim();
        hfApiKey = key;
        localStorage.setItem('hf_api_key', key);
        showNotification('API Key saved successfully!', 'success');
    });

    // --- GPT-OSS-120B Chat Logic ---
    const hfUserInput = document.getElementById('hf-user-input');
    const hfSendBtn = document.getElementById('hf-send-btn');
    const hfMessagesInfo = document.getElementById('hf-messages');

    // Auto-resize textarea
    hfUserInput.addEventListener('input', function() {
        this.style.height = 'auto';
        this.style.height = (this.scrollHeight) + 'px';
    });

    hfUserInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendHfMessage();
        }
    });

    hfSendBtn.addEventListener('click', sendHfMessage);

    document.getElementById('clear-hf-chat').addEventListener('click', () => {
        hfChatHistory = [];
        hfMessagesInfo.innerHTML = '';
        appendMessage('assistant', '🗑️ Chat cleared!');
    });

    function appendMessage(role, content) {
        const msgDiv = document.createElement('div');
        msgDiv.className = `message ${role}`;
        
        const wrapDiv = document.createElement('div');
        
        if (role === 'assistant') {
            const contentDiv = document.createElement('div');
            contentDiv.className = 'message-content';
            contentDiv.innerHTML = marked.parse(content);
            // Highlight code blocks
            contentDiv.querySelectorAll('pre code').forEach((block) => {
                Prism.highlightElement(block);
            });
            wrapDiv.appendChild(contentDiv);
        } else {
            const contentDiv = document.createElement('div');
            contentDiv.className = 'message-content';
            const pText = document.createElement('p');
            pText.textContent = content;
            contentDiv.appendChild(pText);
            wrapDiv.appendChild(contentDiv);
        }
        
        msgDiv.appendChild(wrapDiv);
        hfMessagesInfo.appendChild(msgDiv);
        scrollToBottom();
    }

    function scrollToBottom() {
        hfMessagesInfo.scrollTop = hfMessagesInfo.scrollHeight;
    }

    function showLoadingIndicator() {
        const msgDiv = document.createElement('div');
        msgDiv.className = 'message assistant typing-indicator-wrap';
        msgDiv.innerHTML = `<div class="message-content typing"><span></span><span></span><span></span></div>`;
        hfMessagesInfo.appendChild(msgDiv);
        scrollToBottom();
        return msgDiv;
    }

    async function sendHfMessage() {
        const text = hfUserInput.value.trim();
        if (!text) return;
        
        if (!hfApiKey) {
            showNotification('Please enter your Hugging Face API Token in settings first.', 'error');
            return;
        }

        hfUserInput.value = '';
        hfUserInput.style.height = 'auto';

        appendMessage('user', text);
        hfChatHistory.push({ role: 'user', content: text });

        if (supabaseClient) {
            supabaseClient.from('chat_logs').insert([{ role: 'user', content: text, model: 'gpt-oss-120b' }]).then(({error})=> {
                if(error) console.error('Supabase user insert error', error);
            });
        }

        const loadingId = showLoadingIndicator();

        try {
            const reply = await callHfApi(hfChatHistory);
            loadingId.remove();
            appendMessage('assistant', reply);
            hfChatHistory.push({ role: 'assistant', content: reply });

            if (supabaseClient) {
                supabaseClient.from('chat_logs').insert([{ role: 'assistant', content: reply, model: 'gpt-oss-120b' }]).then(({error})=> {
                    if(error) console.error('Supabase assistant insert error', error);
                });
            }
        } catch (error) {
            loadingId.remove();
            appendMessage('assistant', `❌ Error: ${error.message}`);
            showNotification('Failed to generate response.', 'error');
        }
    }

    async function callHfApi(history) {
        const messages = [
            { role: 'system', content: 'You are a helpful and intelligent AI assistant.' },
            ...history
        ];

        const response = await fetch(HF_API_BASE, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${hfApiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: HF_MODEL,
                messages: messages,
                max_tokens: 2048,
                temperature: 0.7,
                stream: false
            })
        });

        if (!response.ok) {
            let errMsg = response.statusText;
            try {
                const errData = await response.json();
                errMsg = errData.error || errData.message || errMsg;
            } catch (e) {}
            throw new Error(errMsg);
        }

        const data = await response.json();
        return data.choices[0].message.content;
    }

    async function loadChatHistory() {
        if (!supabaseClient) return;
        try {
            const { data, error } = await supabaseClient
                .from('chat_logs')
                .select('*')
                .order('created_at', { ascending: true });
            
            if (error) {
                console.error("Error fetching chat history:", error);
                return;
            }
            if (data && data.length > 0) {
                hfMessagesInfo.innerHTML = ''; // Clear starter message
                
                data.forEach(log => {
                    hfChatHistory.push({ role: log.role, content: log.content });
                    appendMessage(log.role, log.content);
                });
            }
        } catch(e) {
            console.error("Failed to load history:", e);
        }
    }

    // --- FLUX.1-schnell Image Generation Logic ---
    const imgGenerateBtn = document.getElementById('img-generate-btn');
    const imgPromptInput = document.getElementById('img-prompt');
    const imgOutput = document.getElementById('img-output');
    const imgActions = document.getElementById('img-actions');

    imgGenerateBtn.addEventListener('click', generateImage);
    imgPromptInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault();
            generateImage();
        }
    });

    function setImgLoading(isLoading) {
        if (isLoading) {
            imgGenerateBtn.disabled = true;
            imgGenerateBtn.innerHTML = `<span class="btn-spinner"></span><span>Generating...</span>`;
            imgOutput.className = 'img-output-placeholder';
            imgOutput.innerHTML = `<div class="flux-loader"><div class="flux-bar"></div><div class="flux-bar"></div><div class="flux-bar"></div><div class="flux-bar"></div></div><p>Generating image...</p>`;
            imgActions.classList.add('hidden');
        } else {
            imgGenerateBtn.disabled = false;
            imgGenerateBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg><span>Generate Image</span>`;
        }
    }

    async function generateImage() {
        const prompt = imgPromptInput.value.trim();
        if (!prompt) return;

        if (!hfApiKey) {
            showNotification('Please enter your Hugging Face API Token in settings first.', 'error');
            return;
        }

        const steps = document.getElementById('img-steps').value;
        const seedStr = document.getElementById('img-seed').value.trim();

        setImgLoading(true);

        const body = {
            inputs: prompt,
            parameters: {
                num_inference_steps: parseInt(steps)
            }
        };

        if (seedStr !== '') {
            body.parameters.seed = parseInt(seedStr);
        }

        try {
            const res = await fetch(FLUX_API_URL, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${hfApiKey}`,
                    'Content-Type': 'application/json',
                    'Accept': 'image/png'
                },
                body: JSON.stringify(body)
            });

            if (!res.ok) {
                let errMsg = res.statusText;
                try {
                    const errJson = await res.json();
                    errMsg = errJson.error || errJson.message || errMsg;
                } catch(e) {}
                throw new Error(errMsg);
            }

            const blob = await res.blob();
            const objectUrl = URL.createObjectURL(blob);

            imgOutput.innerHTML = '';
            imgOutput.className = 'img-output-result';
            
            const imgEl = document.createElement('img');
            imgEl.className = 'generated-image';
            imgEl.src = objectUrl;
            imgOutput.appendChild(imgEl);

            const downloadLink = document.getElementById('img-download');
            downloadLink.href = objectUrl;
            downloadLink.download = `flux-${Date.now()}.png`;

            imgActions.classList.remove('hidden');
            showNotification('Image generated! 🎨', 'success');

        } catch (error) {
            imgOutput.className = 'img-output-placeholder';
            imgOutput.innerHTML = `<p style="color: #ef4444;">❌ Error: ${error.message}</p>`;
            showNotification('Failed to generate image.', 'error');
        } finally {
            setImgLoading(false);
        }
    }
});
