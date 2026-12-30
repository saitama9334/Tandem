import { FileText, FileCode2, Braces, Users } from 'lucide-react';

/**
 * Decorative product preview for the landing page.
 * It shows the intended workspace layout. It is not interactive.
 */

const tree = [
  { name: 'src', folder: true },
  { name: 'app.js', active: true },
  { name: 'styles.css' },
  { name: 'README.md' },
];

function Line({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div className="wp-code__line">
      <span className="wp-code__num">{n}</span>
      <span className="wp-code__text">{children}</span>
    </div>
  );
}

export function WorkspacePreview() {
  return (
    <figure className="wp">
      <div className="wp__window" aria-hidden="true">
        <div className="wp__bar">
          <div className="wp__dots">
            <span />
            <span />
            <span />
          </div>
          <div className="wp__tab">
            <span className="wp__tab-dot" />
            hello-tandem
            <span className="wp__tab-sep">/</span>
            app.js
          </div>
          <div className="wp__people">
            <span className="wp__person">You</span>
          </div>
        </div>

        <div className="wp__body">
          <div className="wp__tree">
            <p className="wp__panel-label">Files</p>
            <ul>
              {tree.map((item) => (
                <li key={item.name} className={item.active ? 'is-active' : undefined}>
                  {item.folder ? (
                    <span className="wp__folder">
                      <Braces size={13} /> {item.name}
                    </span>
                  ) : (
                    <span className="wp__file">
                      {item.name.endsWith('.css') ? <FileCode2 size={13} /> : <FileText size={13} />}
                      {item.name}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <div className="wp__tree-note">
              <Users size={13} />
              <span>Collaborators: by invitation</span>
            </div>
          </div>

          <div className="wp__code">
            <div className="wp__code-head">
              <span className="mono">src/app.js</span>
              <span className="wp__code-tag">Read-only preview</span>
            </div>
            <div className="wp__code-body mono">
              <Line n={1}>
                <span className="tk-c">// A small task list</span>
              </Line>
              <Line n={2}>
                <span className="tk-k">const</span> tasks <span className="tk-o">=</span> <span className="tk-p">[]</span>;
              </Line>
              <Line n={3}>&nbsp;</Line>
              <Line n={4}>
                <span className="tk-k">function</span> <span className="tk-f">addTask</span>
                <span className="tk-p">(</span>title<span className="tk-p">)</span> <span className="tk-p">{'{'}</span>
              </Line>
              <Line n={5}>
                {'  '}
                <span className="tk-k">const</span> task <span className="tk-o">=</span> <span className="tk-p">{'{'}</span>{' '}
                title, done<span className="tk-o">:</span> <span className="tk-k">false</span>{' '}
                <span className="tk-p">{'};'}</span>
              </Line>
              <Line n={6}>
                {'  '}tasks<span className="tk-p">.</span><span className="tk-f">push</span>
                <span className="tk-p">(</span>task<span className="tk-p">);</span>
              </Line>
              <Line n={7}>
                {'  '}
                <span className="tk-k">return</span> task;
              </Line>
              <Line n={8}>
                <span className="tk-p">{'}'}</span>
              </Line>
              <Line n={9}>&nbsp;</Line>
              <Line n={10}>
                <span className="tk-f">addTask</span>
                <span className="tk-p">(</span>
                <span className="tk-s">'Say hello to the workspace'</span>
                <span className="tk-p">);</span>
              </Line>
              <Line n={11}>
                <span className="tk-f">addTask</span>
                <span className="tk-p">(</span>
                <span className="tk-s">'Read the README'</span>
                <span className="tk-p">);</span>
              </Line>
              <Line n={12}>&nbsp;</Line>
              <Line n={13}>
                <span className="tk-k">export</span> <span className="tk-p">{'{'}</span> tasks, addTask{' '}
                <span className="tk-p">{'};'}</span>
              </Line>
            </div>
          </div>
        </div>

        <div className="wp__status">
          <span>hello-tandem</span>
          <span className="wp__status-sep">·</span>
          <span>main</span>
          <span className="wp__status-spacer" />
          <span>Read-only file viewer</span>
        </div>
      </div>
      <figcaption className="wp__caption">
        An illustration of the workspace. This build includes the layout, a read-only file viewer and project
        tasks. Editing and live collaboration are not included yet.
      </figcaption>
    </figure>
  );
}
