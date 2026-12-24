import pandas as pd, numpy as np
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import OneHotEncoder
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score
from features import StructuralFeatureExtractor
D=pd.read_csv('training_data.csv'); D['conflict_text']=D.left_code.fillna('')+'\n'+D.right_code.fillna('')
X=D[['conflict_text','conflict_category','left_line_count','right_line_count','token_overlap']]; y=D.resolution_strategy
pre=ColumnTransformer([('word',TfidfVectorizer(max_features=3000,ngram_range=(1,2),sublinear_tf=True),'conflict_text'),('char',TfidfVectorizer(max_features=2000,ngram_range=(3,5),analyzer='char_wb',sublinear_tf=True),'conflict_text'),('cat',OneHotEncoder(handle_unknown='ignore'),['conflict_category']),('num',StructuralFeatureExtractor(['left_line_count','right_line_count','token_overlap']),['left_line_count','right_line_count','token_overlap'])])
model=Pipeline([('features',pre),('classifier',RandomForestClassifier(n_estimators=300,min_samples_leaf=2,class_weight='balanced',random_state=42,n_jobs=-1))])
Xtr,Xte,ytr,yte=train_test_split(X,y,test_size=.2,random_state=42,stratify=y);model.fit(Xtr,ytr)
p=model.predict_proba(Xte);pred=model.classes_[p.argmax(axis=1)];conf=p.max(axis=1)
print('all test N',len(yte),'accuracy',accuracy_score(yte,pred),'mean maxprob',conf.mean())
for t in [.35,.40,.45,.50,.55,.60,.65,.70]:
 keep=conf>=t
 print(f'threshold={t:.2f} accepted={keep.sum()}/{len(keep)} coverage={keep.mean():.3f} accuracy={accuracy_score(yte.to_numpy()[keep],pred[keep]):.3f}' if keep.any() else f'threshold={t:.2f} accepted=0')
